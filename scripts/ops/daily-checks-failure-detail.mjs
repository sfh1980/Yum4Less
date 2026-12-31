/**
 * Build the morning-note detail for a failed Daily checks run.
 * Reads the GitHub Actions jobs for this run and, when present, the
 * audit and override summary files written by verify.
 */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * @param {{ jobs?: { name?: string, conclusion?: string, steps?: { name?: string, conclusion?: string }[] }[] }} payload
 */
export function firstFailedStep(payload) {
  for (const job of payload.jobs ?? []) {
    if (job.conclusion !== "failure") continue;
    for (const step of job.steps ?? []) {
      if (step.conclusion === "failure" && step.name) {
        return { job: job.name ?? "", step: step.name };
      }
    }
    if (job.name) {
      return { job: job.name, step: job.name };
    }
  }
  return null;
}

/**
 * @param {{ findings?: { name?: string, advisoryIds?: string[], kind?: string }[] } | null} summary
 */
export function auditFailureDetail(summary) {
  const findings = summary?.findings ?? [];
  if (findings.length === 0) return "";
  return findings
    .map((item) => {
      const ids = (item.advisoryIds ?? []).filter(Boolean).join(" ");
      return ids ? `${item.name} ${ids}` : String(item.name ?? "");
    })
    .filter(Boolean)
    .join("; ");
}

/**
 * @param {{
 *   failed: { step: string } | null,
 *   auditSummary?: { findings?: { name?: string, advisoryIds?: string[] }[] } | null,
 * }} input
 */
export function formatDailyChecksFailureDetail(input) {
  if (!input.failed) return "";
  const parts = [input.failed.step];
  if (/audit/i.test(input.failed.step)) {
    const audit = auditFailureDetail(input.auditSummary ?? null);
    if (audit) parts.push(audit);
  }
  return parts.join("; ");
}

function readJsonIfPresent(path) {
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url.toLowerCase() === pathToFileURL(entry).href.toLowerCase();
}

if (isDirectRun()) {
  const jobsPath = process.argv[2];
  const auditPath = process.argv[3] ?? process.env.YUM4LESS_AUDIT_SUMMARY_PATH;
  const payload = jobsPath ? readJsonIfPresent(jobsPath) : { jobs: [] };
  const failed = firstFailedStep(payload ?? { jobs: [] });
  const detail = formatDailyChecksFailureDetail({
    failed,
    auditSummary: readJsonIfPresent(auditPath),
  });
  process.stdout.write(detail);
}
