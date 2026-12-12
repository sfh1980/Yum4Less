import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SKIP_WINDOW_MS,
  businessDayStartMs,
  resolveDailyChecksSkip,
  writeSkipOutput,
} from "./daily-checks-skip.mjs";

const NOW = "2026-12-11T09:20:00.000Z";
const ZONE = "America/New_York";
const BRANCH = "master";
const THIS_RUN = "9000";

function isoAtAge(ageMs) {
  return new Date(Date.parse(NOW) - ageMs).toISOString();
}

function runsPayload(runs) {
  return { workflow_runs: runs };
}

function successRun(id, ageMs, branch = BRANCH) {
  return successAt(id, isoAtAge(ageMs), branch);
}

function successAt(id, updatedAt, branch = BRANCH) {
  return {
    id,
    head_branch: branch,
    conclusion: "success",
    updated_at: updatedAt,
  };
}

function jobsPayload(conclusion) {
  return { jobs: [{ name: "verify", conclusion }] };
}

/**
 * @param {string} eventName
 * @param {string} reason
 * @param {(url: string) => Promise<unknown>} fetchJson
 */
function resolve(eventName, reason, fetchJson, options = {}) {
  return resolveDailyChecksSkip({
    eventName,
    reason,
    branch: BRANCH,
    thisRunId: THIS_RUN,
    nowIso: options.nowIso ?? NOW,
    timeZone: options.timeZone ?? ZONE,
    repo: "sfh1980/Yum4Less",
    fetchJson,
  });
}

describe("resolveDailyChecksSkip", () => {
  it("runs a plain manual dispatch in full and does not call the API", async () => {
    let calls = 0;
    const result = await resolve("workflow_dispatch", "", async () => {
      calls += 1;
      return {};
    });

    expect(result.skip).toBe(false);
    expect(calls).toBe(0);
    expect(result.detail).toMatch(/full checks/);
  });

  it("runs a dispatch with any other reason in full", async () => {
    let calls = 0;
    const result = await resolve("workflow_dispatch", "manual", async () => {
      calls += 1;
      return {};
    });

    expect(result.skip).toBe(false);
    expect(calls).toBe(0);
  });

  it("skips a schedule when verify succeeded within 20 hours on the same branch", async () => {
    const urls = [];
    const result = await resolve("schedule", "", async (url) => {
      urls.push(url);
      if (url.includes("/workflows/daily-checks.yml/runs")) {
        return runsPayload([successRun(42, SKIP_WINDOW_MS)]);
      }
      return jobsPayload("success");
    });

    expect(result.skip).toBe(true);
    expect(result.detail).toMatch(/Run 42/);
    expect(urls.some((url) => url.includes("status=success&per_page=30"))).toBe(true);
    expect(urls.some((url) => url.includes("/actions/runs/42/jobs"))).toBe(true);
  });

  it("runs a nas dispatch when the last verify success was yesterday at 22:00", async () => {
    const urls = [];
    const result = await resolve(
      "workflow_dispatch",
      "nas",
      async (url) => {
        urls.push(url);
        return runsPayload([successAt(22, "2026-12-12T03:00:00.000Z")]);
      },
      { nowIso: "2026-12-12T09:20:00.000Z" },
    );

    expect(result.skip).toBe(false);
    expect(result.detail).toMatch(/midnight America\/New_York/);
    expect(urls.some((url) => url.includes("/jobs"))).toBe(false);
  });

  it("skips a nas dispatch when a manual run completed verify today at 04:00", async () => {
    const result = await resolve(
      "workflow_dispatch",
      " nas ",
      async (url) => {
        if (url.includes("/workflows/daily-checks.yml/runs")) {
          return runsPayload([successAt(4, "2026-12-12T09:00:00.000Z")]);
        }
        return jobsPayload("success");
      },
      { nowIso: "2026-12-12T09:20:00.000Z" },
    );

    expect(result.skip).toBe(true);
    expect(result.detail).toMatch(/Run 4/);
    expect(result.detail).toMatch(/since midnight America\/New_York/);
  });

  it("skips a schedule run 18 hours after a successful verify", async () => {
    const result = await resolve(
      "schedule",
      "",
      async (url) => {
        if (url.includes("/workflows/daily-checks.yml/runs")) {
          return runsPayload([successAt(18, "2026-12-11T09:20:00.000Z")]);
        }
        return jobsPayload("success");
      },
      { nowIso: "2026-12-12T03:20:00.000Z" },
    );

    expect(result.skip).toBe(true);
    expect(result.detail).toMatch(/within the last 20 hours/);
  });

  it("runs a schedule run 21 hours after a successful verify", async () => {
    const urls = [];
    const result = await resolve(
      "schedule",
      "",
      async (url) => {
        urls.push(url);
        return runsPayload([successAt(21, "2026-12-11T09:20:00.000Z")]);
      },
      { nowIso: "2026-12-12T06:20:00.000Z" },
    );

    expect(result.skip).toBe(false);
    expect(result.detail).toMatch(/within the last 20 hours/);
    expect(urls.some((url) => url.includes("/jobs"))).toBe(false);
  });

  it("uses the Eastern midnight on a fall-back morning, not the offset after the change", async () => {
    expect(businessDayStartMs(Date.parse("2026-11-01T09:20:00.000Z"), ZONE)).toBe(
      Date.parse("2026-11-01T04:00:00.000Z"),
    );
    expect(businessDayStartMs(Date.parse("2026-03-08T08:20:00.000Z"), ZONE)).toBe(
      Date.parse("2026-03-08T05:00:00.000Z"),
    );

    const afterMidnight = await resolve(
      "workflow_dispatch",
      "nas",
      async (url) => {
        if (url.includes("/jobs")) {
          return jobsPayload("success");
        }
        return runsPayload([successAt(30, "2026-11-01T04:30:00.000Z")]);
      },
      { nowIso: "2026-11-01T09:20:00.000Z" },
    );
    expect(afterMidnight.skip).toBe(true);

    const previousEvening = await resolve(
      "workflow_dispatch",
      "nas",
      async () => runsPayload([successAt(22, "2026-11-01T02:00:00.000Z")]),
      { nowIso: "2026-11-01T09:20:00.000Z" },
    );
    expect(previousEvening.skip).toBe(false);
  });

  it("runs a nas dispatch in full when the business time zone is missing", async () => {
    let calls = 0;
    const result = await resolveDailyChecksSkip({
      eventName: "workflow_dispatch",
      reason: "nas",
      branch: BRANCH,
      thisRunId: THIS_RUN,
      nowIso: "2026-12-12T09:20:00.000Z",
      timeZone: "",
      repo: "sfh1980/Yum4Less",
      fetchJson: async () => {
        calls += 1;
        return {};
      },
    });

    expect(result.skip).toBe(false);
    expect(calls).toBe(0);
    expect(result.detail).toMatch(/YUM4LESS_BUSINESS_TIME_ZONE is not set/);
  });

  it("runs when the last verify success is older than 20 hours", async () => {
    const urls = [];
    const result = await resolve("schedule", "", async (url) => {
      urls.push(url);
      return runsPayload([successRun(42, SKIP_WINDOW_MS + 1)]);
    });

    expect(result.skip).toBe(false);
    expect(urls).toHaveLength(1);
  });

  it("runs when the recent success skipped verify", async () => {
    const result = await resolve("schedule", "", async (url) => {
      if (url.includes("/jobs")) {
        return jobsPayload("skipped");
      }
      return runsPayload([successRun(42, 60 * 1000)]);
    });

    expect(result.skip).toBe(false);
  });

  it("ignores another branch and this run", async () => {
    const result = await resolve("schedule", "", async () =>
      runsPayload([
        successRun(THIS_RUN, 60 * 1000),
        successRun(11, 60 * 1000, "some-pr"),
      ]),
    );

    expect(result.skip).toBe(false);
  });

  it("runs in full when listing runs fails", async () => {
    const result = await resolve("schedule", "", async () => {
      throw new Error("GitHub API HTTP 401");
    });

    expect(result.skip).toBe(false);
    expect(result.detail).toMatch(/Could not list workflow runs/);
  });

  it("runs in full when a job lookup fails", async () => {
    const result = await resolve("schedule", "", async (url) => {
      if (url.includes("/jobs")) {
        throw new Error("GitHub API HTTP 500");
      }
      return runsPayload([successRun(42, 60 * 1000)]);
    });

    expect(result.skip).toBe(false);
    expect(result.detail).toMatch(/Could not read jobs for run 42/);
  });

  it("writes skip=false for the workflow output", () => {
    const dir = mkdtempSync(join(tmpdir(), "daily-checks-skip-"));
    const output = join(dir, "github-output.txt");
    writeSkipOutput(false, output);
    expect(readFileSync(output, "utf8")).toBe("skip=false\n");
  });
});
