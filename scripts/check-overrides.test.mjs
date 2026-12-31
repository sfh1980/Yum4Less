import { describe, expect, it } from "vitest";
import {
  evaluateOverrides,
  formatOverrideTable,
  newerPatchSameMajor,
  overrideMorningLine,
  parseOverrideKey,
} from "./check-overrides.mjs";

describe("check-overrides", () => {
  it("parses a major-qualified override key", () => {
    expect(parseOverrideKey("brace-expansion@1")).toEqual({
      name: "brace-expansion",
      major: 1,
      key: "brace-expansion@1",
    });
  });

  it("finds a newer patch of the same major", () => {
    expect(newerPatchSameMajor(["4.3.2", "4.3.3", "5.0.0"], "4.3.2")).toBe("4.3.3");
    expect(newerPatchSameMajor(["4.3.3"], "4.3.3")).toBeNull();
  });

  it("flags a pin that is no longer needed, vulnerable, or behind a patch", () => {
    const result = evaluateOverrides({
      overrides: { "js-yaml": "4.3.2", vite: "8.3.7" },
      lockfile: {
        packages: {
          "": { devDependencies: { vitest: "4.1.12" } },
          "node_modules/js-yaml": { version: "4.3.2" },
          "node_modules/@eslint/eslintrc": {
            version: "3.3.5",
            dependencies: { "js-yaml": "^4.3.2" },
          },
          "node_modules/vite": { version: "8.3.7" },
          "node_modules/vitest": {
            version: "4.1.12",
            dependencies: { vite: "^8.3.0" },
          },
        },
      },
      versionsByPackage: {
        "js-yaml": ["4.3.2", "4.3.3"],
        vite: ["8.3.7"],
      },
      auditReport: {
        vulnerabilities: {
          "js-yaml": {
            severity: "high",
            via: [
              {
                url: "https://github.com/advisories/GHSA-2xrw-5p2q-h55j",
                severity: "high",
              },
            ],
          },
        },
      },
    });

    const jsYaml = result.rows.find((row) => row.key === "js-yaml");
    expect(jsYaml?.vulnerable).toBe(true);
    expect(jsYaml?.newerPatch).toBe("4.3.3");
    expect(jsYaml?.needsYou).toBe(true);
    expect(result.needsYou).toBe(true);
    expect(formatOverrideTable(result.rows)).toContain("js-yaml");
    expect(overrideMorningLine(result)).toContain("GHSA-2xrw-5p2q-h55j");
  });

  it("does not flag a pin that is still required and current", () => {
    const result = evaluateOverrides({
      overrides: { parse5: "8.1.1" },
      lockfile: {
        packages: {
          "node_modules/parse5": { version: "8.1.1" },
          "node_modules/jsdom": {
            version: "29.1.1",
            dependencies: { parse5: "8.0.1" },
          },
        },
      },
      versionsByPackage: { parse5: ["8.0.1", "8.1.1"] },
      auditReport: { vulnerabilities: {} },
    });
    expect(result.rows[0]?.stillNeeded).toBe(true);
    expect(result.rows[0]?.needsYou).toBe(false);
    expect(overrideMorningLine(result)).toBe("");
  });
});
