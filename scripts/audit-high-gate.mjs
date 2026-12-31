/**
 * High-severity npm audit gate for CI image publish.
 *
 * Production high/critical findings always fail.
 * Dev-only high/critical findings fail unless
 * YUM4LESS_AUDIT_ALLOW_DEV_HIGH=1 (master image publish).
 *
 * Usage: npm run audit:high
 */

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const AUDIT_ALLOW_DEV_HIGH_ENV = "YUM4LESS_AUDIT_ALLOW_DEV_HIGH";
export const AUDIT_SUMMARY_PATH_ENV = "YUM4LESS_AUDIT_SUMMARY_PATH";

/**
 * @param {{ vulnerabilities?: Record<string, { severity?: string, via?: unknown[] }> }} report
 * @returns {{ blocking: { name: string, severity: string, advisoryUrls: string[], advisoryIds: string[] }[] }}
 */
export function judgeHighAudit(report) {
  const vulns = report?.vulnerabilities ?? {};
  const blocking = [];

  function roots(name, seen = new Set()) {
    if (seen.has(name)) return { urls: [], ids: [] };
    seen.add(name);
    const entry = vulns[name];
    if (!entry) return { urls: [], ids: [] };
    const urls = [];
    const ids = [];
    for (const via of entry.via ?? []) {
      if (typeof via === "string") {
        const nested = roots(via, seen);
        urls.push(...nested.urls);
        ids.push(...nested.ids);
      } else if (via && typeof via === "object" && "url" in via) {
        const url = String(via.url);
        urls.push(url);
        const id = advisoryIdFromUrl(url);
        if (id) ids.push(id);
      }
    }
    return { urls, ids };
  }

  for (const [name, entry] of Object.entries(vulns)) {
    if (entry.severity !== "high" && entry.severity !== "critical") continue;
    const found = roots(name);
    blocking.push({
      name,
      severity: entry.severity,
      advisoryUrls: found.urls,
      advisoryIds: [...new Set(found.ids)],
    });
  }

  return { blocking };
}

/**
 * @param {string} url
 */
export function advisoryIdFromUrl(url) {
  const match = /GHSA-[0-9a-z-]+/i.exec(url);
  return match ? match[0] : "";
}

/**
 * @param {{
 *   allReport: { vulnerabilities?: Record<string, { severity?: string, via?: unknown[] }> },
 *   prodReport: { vulnerabilities?: Record<string, { severity?: string, via?: unknown[] }> },
 * }} input
 */
export function classifyHighAudit(input) {
  const all = judgeHighAudit(input.allReport).blocking;
  const prodNames = new Set(
    judgeHighAudit(input.prodReport).blocking.map((item) => item.name),
  );
  return all.map((item) => ({
    ...item,
    kind: prodNames.has(item.name) ? "production" : "dev-only",
  }));
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function allowDevHigh(env = process.env) {
  return env[AUDIT_ALLOW_DEV_HIGH_ENV]?.trim() === "1";
}

/**
 * @param {ReturnType<typeof classifyHighAudit>} findings
 * @param {{ allowDevHigh?: boolean }} [options]
 */
export function decideHighAuditExit(findings, options = {}) {
  const production = findings.filter((item) => item.kind === "production");
  const devOnly = findings.filter((item) => item.kind === "dev-only");
  const allowDev = options.allowDevHigh === true;
  const fail = production.length > 0 || (!allowDev && devOnly.length > 0);
  return { fail, production, devOnly };
}

/**
 * @param {{ name: string, severity: string, kind: string, advisoryUrls: string[], advisoryIds: string[] }} item
 */
export function formatHighAuditFinding(item) {
  const ids =
    item.advisoryIds.length > 0
      ? item.advisoryIds.join(" ")
      : item.advisoryUrls.length > 0
        ? item.advisoryUrls.join(" ")
        : "no advisory url";
  return `high audit: ${item.name} (${item.severity}, ${item.kind}) ${ids}`;
}

/**
 * @param {string[]} args
 */
function loadAuditReport(args) {
  const result = spawnSync("npm", args, {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const stdout = result.stdout ?? "";
  if (!stdout.trim()) {
    const stderr = result.stderr ?? "";
    throw new Error(stderr || `npm ${args.join(" ")} exited ${result.status}`);
  }
  return JSON.parse(stdout);
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url.toLowerCase() === pathToFileURL(entry).href.toLowerCase();
}

if (isDirectRun()) {
  const allReport = loadAuditReport(["audit", "--json"]);
  const prodReport = loadAuditReport(["audit", "--omit=dev", "--json"]);
  const findings = classifyHighAudit({ allReport, prodReport });
  const decision = decideHighAuditExit(findings, {
    allowDevHigh: allowDevHigh(),
  });

  const summary = {
    findings,
    production: decision.production,
    devOnly: decision.devOnly,
    allowDevHigh: allowDevHigh(),
    fail: decision.fail,
  };
  const summaryPath = process.env[AUDIT_SUMMARY_PATH_ENV]?.trim();
  if (summaryPath) {
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  }

  if (findings.length === 0) {
    console.log("high audit: no high or critical advisories.");
    process.exit(0);
  }

  for (const item of findings) {
    console.error(formatHighAuditFinding(item));
  }
  if (decision.fail) {
    process.exit(1);
  }
  console.log(
    "high audit: production dependencies are clear. Dev-only findings are listed above and do not block image publish.",
  );
}
