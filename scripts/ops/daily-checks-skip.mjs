/**
 * Decides whether an automatic daily-checks start should skip the full run.
 *
 * A schedule start, or a workflow_dispatch whose reason is "nas", skips when
 * another run on the same branch already completed the verify job successfully
 * within the last 20 hours. Any other start runs the full checks. A failed
 * GitHub API read also runs the full checks.
 *
 * Usage (GitHub Actions): node scripts/ops/daily-checks-skip.mjs
 */

import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SKIP_WINDOW_MS = 20 * 60 * 60 * 1000;

/**
 * @param {string} eventName
 * @param {string | undefined | null} reason
 */
export function isAutomaticDailyCheckStart(eventName, reason) {
  if (eventName === "schedule") {
    return true;
  }
  return eventName === "workflow_dispatch" && String(reason ?? "").trim() === "nas";
}

/**
 * @param {{ jobs?: { name?: string, conclusion?: string | null }[] } | null | undefined} jobsPayload
 */
export function verifyJobSucceeded(jobsPayload) {
  const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : [];
  return jobs.some((job) => job?.name === "verify" && job?.conclusion === "success");
}

/**
 * @param {{ workflow_runs?: { id?: number | string, head_branch?: string, conclusion?: string | null, updated_at?: string }[] } | null | undefined} runsPayload
 * @param {{ branch: string, thisRunId: string, nowIso: string }} scope
 */
export function candidateRuns(runsPayload, scope) {
  const nowMs = Date.parse(scope.nowIso);
  const runs = Array.isArray(runsPayload?.workflow_runs) ? runsPayload.workflow_runs : [];
  if (!Number.isFinite(nowMs)) {
    return [];
  }

  return runs.filter((run) => {
    if (String(run?.id ?? "") === String(scope.thisRunId)) {
      return false;
    }
    if (run?.head_branch !== scope.branch) {
      return false;
    }
    if (run?.conclusion !== "success") {
      return false;
    }
    const updatedMs = Date.parse(run?.updated_at ?? "");
    if (!Number.isFinite(updatedMs)) {
      return false;
    }
    const ageMs = nowMs - updatedMs;
    return ageMs >= 0 && ageMs <= SKIP_WINDOW_MS;
  });
}

/**
 * @param {{ eventName: string, reason?: string | null, runs?: { id?: number | string, verifySucceeded?: boolean }[] }} input
 */
export function decideDailyChecksSkip(input) {
  if (!isAutomaticDailyCheckStart(input.eventName, input.reason)) {
    return {
      skip: false,
      detail: "This start is not an automatic daily check. Running the full checks.",
    };
  }

  const hit = (input.runs ?? []).find((run) => run.verifySucceeded);
  if (hit) {
    return {
      skip: true,
      detail: `Run ${hit.id} completed verify successfully within the last 20 hours. Skipping verify, integration, e2e, site, and report.`,
    };
  }

  return {
    skip: false,
    detail: "No successful verify in the last 20 hours. Running the full checks.",
  };
}

/**
 * @param {{
 *   eventName: string,
 *   reason?: string | null,
 *   branch: string,
 *   thisRunId: string,
 *   nowIso: string,
 *   repo: string,
 *   fetchJson: (url: string) => Promise<unknown>,
 * }} input
 */
export async function resolveDailyChecksSkip(input) {
  if (!isAutomaticDailyCheckStart(input.eventName, input.reason)) {
    return decideDailyChecksSkip({
      eventName: input.eventName,
      reason: input.reason,
      runs: [],
    });
  }

  const runsUrl = `https://api.github.com/repos/${input.repo}/actions/workflows/daily-checks.yml/runs?status=success&per_page=30`;
  let runsPayload;
  try {
    runsPayload = await input.fetchJson(runsUrl);
  } catch {
    return {
      skip: false,
      detail: "Could not list workflow runs. Running the full checks.",
    };
  }

  const candidates = candidateRuns(
    /** @type {{ workflow_runs?: { id?: number | string, head_branch?: string, conclusion?: string | null, updated_at?: string }[] }} */ (
      runsPayload
    ),
    {
      branch: input.branch,
      thisRunId: input.thisRunId,
      nowIso: input.nowIso,
    },
  );

  /** @type {{ id: number | string, verifySucceeded: boolean }[]} */
  const annotated = [];
  for (const run of candidates) {
    const jobsUrl = `https://api.github.com/repos/${input.repo}/actions/runs/${run.id}/jobs?per_page=20`;
    let jobsPayload;
    try {
      jobsPayload = await input.fetchJson(jobsUrl);
    } catch {
      return {
        skip: false,
        detail: `Could not read jobs for run ${run.id}. Running the full checks.`,
      };
    }
    annotated.push({
      id: /** @type {number | string} */ (run.id),
      verifySucceeded: verifyJobSucceeded(
        /** @type {{ jobs?: { name?: string, conclusion?: string | null }[] }} */ (jobsPayload),
      ),
    });
  }

  return decideDailyChecksSkip({
    eventName: input.eventName,
    reason: input.reason,
    runs: annotated,
  });
}

/**
 * @param {boolean} skip
 * @param {string | undefined} githubOutputPath
 */
export function writeSkipOutput(skip, githubOutputPath) {
  if (!githubOutputPath) {
    return;
  }
  appendFileSync(githubOutputPath, `skip=${skip ? "true" : "false"}\n`);
}

/**
 * @param {string} url
 * @param {string} token
 */
async function githubFetchJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub API HTTP ${response.status}`);
  }
  return response.json();
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return import.meta.url.toLowerCase() === pathToFileURL(entry).href.toLowerCase();
}

if (isDirectRun()) {
  const result = await resolveDailyChecksSkip({
    eventName: process.env.EVENT_NAME ?? "",
    reason: process.env.DISPATCH_REASON ?? "",
    branch: process.env.THIS_BRANCH ?? "",
    thisRunId: process.env.THIS_RUN ?? "",
    nowIso: new Date().toISOString(),
    repo: process.env.REPO ?? "",
    fetchJson: (url) => githubFetchJson(url, process.env.GH_TOKEN ?? ""),
  });
  console.log(result.detail);
  writeSkipOutput(result.skip, process.env.GITHUB_OUTPUT);
}
