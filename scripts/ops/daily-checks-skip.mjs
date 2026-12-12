/**
 * Decides whether an automatic daily-checks start should skip the full run.
 *
 * A workflow_dispatch whose reason is "nas" skips when another run on the same
 * branch already completed the verify job successfully since 00:00 in
 * YUM4LESS_BUSINESS_TIME_ZONE (America/New_York on the daily-checks job).
 * A schedule start keeps a 20-hour window. Any other start runs the full
 * checks. A failed GitHub API read, or a missing time zone, also runs the
 * full checks.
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
export function isNasDailyCheckStart(eventName, reason) {
  return eventName === "workflow_dispatch" && String(reason ?? "").trim() === "nas";
}

/**
 * @param {string} eventName
 * @param {string | undefined | null} reason
 */
export function isAutomaticDailyCheckStart(eventName, reason) {
  return eventName === "schedule" || isNasDailyCheckStart(eventName, reason);
}

/**
 * Same check as readBusinessTimeZone. An empty string means unset or invalid,
 * and the caller runs the full checks instead of guessing a zone.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function readDailyChecksTimeZone(env = process.env) {
  const zone = String(env.YUM4LESS_BUSINESS_TIME_ZONE ?? "").trim();
  if (!zone) {
    return "";
  }
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    return "";
  }
  return zone;
}

/**
 * UTC instant of 00:00 on the calendar day that contains nowMs in timeZone.
 * The calendar date uses the same en-CA formatting as formatBusinessCalendarDate.
 * The offset is taken at that local midnight, then checked again, so a
 * fall-back morning does not use the post-change offset for the whole day.
 *
 * @param {number} nowMs
 * @param {string} timeZone
 */
export function businessDayStartMs(nowMs, timeZone) {
  if (!Number.isFinite(nowMs) || !timeZone) {
    return Number.NaN;
  }
  let calendarDate;
  try {
    calendarDate = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(nowMs));
  } catch {
    return Number.NaN;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(calendarDate);
  if (!match) {
    return Number.NaN;
  }
  const wallAsUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0);
  const offset = zoneOffsetMs(wallAsUtc, timeZone);
  if (!Number.isFinite(offset)) {
    return Number.NaN;
  }
  const adjusted = wallAsUtc - offset;
  const offsetAtMidnight = zoneOffsetMs(adjusted, timeZone);
  if (!Number.isFinite(offsetAtMidnight)) {
    return Number.NaN;
  }
  return wallAsUtc - offsetAtMidnight;
}

/**
 * Wall clock interpreted as UTC, minus the real UTC instant. Negative when
 * the zone is behind UTC.
 *
 * @param {number} utcMs
 * @param {string} timeZone
 */
function zoneOffsetMs(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const value = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = value("hour") === "24" ? "0" : value("hour");
  const asUtc = Date.UTC(
    Number(value("year")),
    Number(value("month")) - 1,
    Number(value("day")),
    Number(hour),
    Number(value("minute")),
    Number(value("second")),
  );
  if (!Number.isFinite(asUtc)) {
    return Number.NaN;
  }
  return asUtc - utcMs;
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
 * @param {{ branch: string, thisRunId: string, nowIso: string, earliestMs: number }} scope
 */
export function candidateRuns(runsPayload, scope) {
  const nowMs = Date.parse(scope.nowIso);
  const runs = Array.isArray(runsPayload?.workflow_runs) ? runsPayload.workflow_runs : [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(scope.earliestMs)) {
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
    return updatedMs >= scope.earliestMs && updatedMs <= nowMs;
  });
}

/**
 * @param {string} eventName
 * @param {string | undefined | null} reason
 * @param {string} nowIso
 * @param {string} timeZone
 */
export function earliestVerifyMs(eventName, reason, nowIso, timeZone) {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    return Number.NaN;
  }
  if (isNasDailyCheckStart(eventName, reason)) {
    return businessDayStartMs(nowMs, timeZone);
  }
  return nowMs - SKIP_WINDOW_MS;
}

/**
 * @param {string} eventName
 * @param {string | undefined | null} reason
 * @param {string} timeZone
 */
function skipWindowPhrase(eventName, reason, timeZone) {
  if (isNasDailyCheckStart(eventName, reason)) {
    return `since midnight ${timeZone}`;
  }
  return "within the last 20 hours";
}

/**
 * @param {{ eventName: string, reason?: string | null, timeZone?: string, runs?: { id?: number | string, verifySucceeded?: boolean }[] }} input
 */
export function decideDailyChecksSkip(input) {
  if (!isAutomaticDailyCheckStart(input.eventName, input.reason)) {
    return {
      skip: false,
      detail: "This start is not an automatic daily check. Running the full checks.",
    };
  }

  const phrase = skipWindowPhrase(input.eventName, input.reason, input.timeZone ?? "");
  const hit = (input.runs ?? []).find((run) => run.verifySucceeded);
  if (hit) {
    return {
      skip: true,
      detail: `Run ${hit.id} completed verify successfully ${phrase}. Skipping verify, integration, e2e, site, and report.`,
    };
  }

  return {
    skip: false,
    detail: `No successful verify ${phrase}. Running the full checks.`,
  };
}

/**
 * @param {{
 *   eventName: string,
 *   reason?: string | null,
 *   branch: string,
 *   thisRunId: string,
 *   nowIso: string,
 *   timeZone?: string,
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

  const timeZone = input.timeZone ?? readDailyChecksTimeZone();
  if (isNasDailyCheckStart(input.eventName, input.reason) && !timeZone) {
    return {
      skip: false,
      detail: "YUM4LESS_BUSINESS_TIME_ZONE is not set. Running the full checks.",
    };
  }

  const earliestMs = earliestVerifyMs(input.eventName, input.reason, input.nowIso, timeZone);
  if (!Number.isFinite(earliestMs)) {
    return {
      skip: false,
      detail: "Could not read the skip window. Running the full checks.",
    };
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
      earliestMs,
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
    timeZone,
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
    timeZone: readDailyChecksTimeZone(),
    repo: process.env.REPO ?? "",
    fetchJson: (url) => githubFetchJson(url, process.env.GH_TOKEN ?? ""),
  });
  console.log(result.detail);
  writeSkipOutput(result.skip, process.env.GITHUB_OUTPUT);
}
