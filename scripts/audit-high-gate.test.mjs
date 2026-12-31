import { describe, expect, it } from "vitest";
import {
  classifyHighAudit,
  decideHighAuditExit,
  formatHighAuditFinding,
  judgeHighAudit,
} from "./audit-high-gate.mjs";

const bracesVia = {
  url: "https://github.com/advisories/GHSA-vfj7-8cjw-p6xm",
  severity: "high",
};

describe("judgeHighAudit", () => {
  it("blocks a high braces chain", () => {
    const result = judgeHighAudit({
      vulnerabilities: {
        braces: { severity: "high", via: [bracesVia] },
        micromatch: { severity: "high", via: ["braces"] },
        "eslint-config-next": { severity: "high", via: ["micromatch"] },
        vitest: { severity: "moderate", via: [{ url: "https://example.test/moderate", severity: "moderate" }] },
      },
    });

    expect(result.blocking.map((item) => item.name)).toEqual([
      "braces",
      "micromatch",
      "eslint-config-next",
    ]);
  });

  it("blocks a different high advisory", () => {
    const result = judgeHighAudit({
      vulnerabilities: {
        sharp: {
          severity: "high",
          via: [{ url: "https://github.com/advisories/GHSA-wq5f-xc86-pv6w", severity: "high" }],
        },
        next: { severity: "high", via: ["sharp"] },
      },
    });

    expect(result.blocking.map((item) => item.name)).toEqual(["sharp", "next"]);
  });

  it("blocks a package that mixes braces with another advisory", () => {
    const result = judgeHighAudit({
      vulnerabilities: {
        braces: { severity: "high", via: [bracesVia] },
        "eslint-config-next": {
          severity: "high",
          via: [
            "braces",
            { url: "https://github.com/advisories/GHSA-other-other-other", severity: "high" },
          ],
        },
      },
    });

    expect(result.blocking.map((item) => item.name)).toEqual(["braces", "eslint-config-next"]);
  });

  it("blocks the picomatch advisory with no exception", () => {
    const result = judgeHighAudit({
      vulnerabilities: {
        picomatch: {
          severity: "high",
          via: [{ url: "https://github.com/advisories/GHSA-fc5q-39xc-vjpf", severity: "high" }],
        },
        vite: { severity: "high", via: ["picomatch"] },
      },
    });

    expect(result.blocking.map((item) => item.name)).toEqual(["picomatch", "vite"]);
  });

  it("passes when the report has no high or critical findings", () => {
    const result = judgeHighAudit({ vulnerabilities: {} });
    expect(result.blocking).toEqual([]);
  });
});

describe("classifyHighAudit", () => {
  const jsYaml = {
    url: "https://github.com/advisories/GHSA-2xrw-5p2q-h55j",
    severity: "high",
  };

  it("marks a finding that is absent from omit=dev as dev-only", () => {
    const findings = classifyHighAudit({
      allReport: {
        vulnerabilities: {
          "js-yaml": { severity: "high", via: [jsYaml] },
        },
      },
      prodReport: { vulnerabilities: {} },
    });
    expect(findings).toEqual([
      expect.objectContaining({
        name: "js-yaml",
        kind: "dev-only",
        advisoryIds: ["GHSA-2xrw-5p2q-h55j"],
      }),
    ]);
    expect(formatHighAuditFinding(findings[0])).toContain("dev-only");
    expect(decideHighAuditExit(findings).fail).toBe(true);
    expect(decideHighAuditExit(findings, { allowDevHigh: true }).fail).toBe(false);
  });

  it("marks a finding that remains in omit=dev as production", () => {
    const findings = classifyHighAudit({
      allReport: {
        vulnerabilities: {
          sharp: {
            severity: "high",
            via: [{ url: "https://github.com/advisories/GHSA-wq5f-xc86-pv6w", severity: "high" }],
          },
        },
      },
      prodReport: {
        vulnerabilities: {
          sharp: {
            severity: "high",
            via: [{ url: "https://github.com/advisories/GHSA-wq5f-xc86-pv6w", severity: "high" }],
          },
        },
      },
    });
    expect(findings[0]?.kind).toBe("production");
    expect(formatHighAuditFinding(findings[0])).toContain("production");
    expect(decideHighAuditExit(findings, { allowDevHigh: true }).fail).toBe(true);
  });
});
