import { describe, expect, it } from "vitest";
import {
  firstFailedStep,
  formatDailyChecksFailureDetail,
} from "./daily-checks-failure-detail.mjs";

describe("daily-checks failure detail", () => {
  it("names the failing step and the audit package", () => {
    const failed = firstFailedStep({
      jobs: [
        {
          name: "verify",
          conclusion: "failure",
          steps: [
            { name: "Install dependencies", conclusion: "success" },
            { name: "Audit dependencies", conclusion: "failure" },
          ],
        },
      ],
    });
    expect(failed).toEqual({ job: "verify", step: "Audit dependencies" });
    expect(
      formatDailyChecksFailureDetail({
        failed,
        auditSummary: {
          findings: [
            {
              name: "js-yaml",
              advisoryIds: ["GHSA-2xrw-5p2q-h55j"],
            },
          ],
        },
      }),
    ).toBe("Audit dependencies; js-yaml GHSA-2xrw-5p2q-h55j");
  });
});
