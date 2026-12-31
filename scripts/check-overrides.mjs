/**
 * Report whether each package.json override is still needed, whether the
 * pinned version is in an advisory, and whether a newer patch of the same
 * major is listed in local npm metadata.
 *
 * Newer-patch lookup uses `npm view --offline` only. Advisory lookup uses
 * the same `npm audit --json` report as the high gate.
 *
 * Usage: npm run check:overrides
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { advisoryIdFromUrl } from "./audit-high-gate.mjs";

export const OVERRIDE_SUMMARY_PATH_ENV = "YUM4LESS_OVERRIDE_SUMMARY_PATH";

/**
 * @param {string} key
 */
export function parseOverrideKey(key) {
  const match = /^(.*)@(\d+)$/.exec(key);
  if (match) {
    return { name: match[1], major: Number(match[2]), key };
  }
  return { name: key, major: null, key };
}

/**
 * @param {string} version
 */
export function parseSemver(version) {
  const rawVersion = String(version).trim();
  if (rawVersion.includes("-")) return null;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(rawVersion);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

/**
 * @param {string} left
 * @param {string} right
 */
export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * @param {string} version
 * @param {string} range
 */
export function versionSatisfies(version, range) {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  const trimmed = String(range).trim();
  if (!trimmed || trimmed === "*" || trimmed === "latest") return true;
  if (trimmed.includes("||")) {
    return trimmed.split("||").some((part) => versionSatisfies(version, part));
  }
  if (trimmed.startsWith("^")) {
    const base = parseSemver(trimmed.slice(1));
    if (!base) return false;
    if (parsed.major !== base.major) return false;
    return compareSemver(parsed.raw, base.raw) >= 0;
  }
  if (trimmed.startsWith("~")) {
    const base = parseSemver(trimmed.slice(1));
    if (!base) return false;
    return (
      parsed.major === base.major &&
      parsed.minor === base.minor &&
      parsed.patch >= base.patch
    );
  }
  const comparator = /^(>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)/.exec(trimmed);
  if (comparator) {
    const op = comparator[1] ?? "=";
    const cmp = compareSemver(parsed.raw, comparator[2]);
    if (op === ">=") return cmp >= 0;
    if (op === "<=") return cmp <= 0;
    if (op === ">") return cmp > 0;
    if (op === "<") return cmp < 0;
    return cmp === 0;
  }
  return parsed.raw === trimmed;
}

/**
 * @param {string[]} versions
 * @param {string} range
 * @param {number | null} major
 */
export function highestSatisfying(versions, range, major) {
  const matching = versions
    .filter((version) => {
      const parsed = parseSemver(version);
      if (!parsed) return false;
      if (major !== null && parsed.major !== major) return false;
      return versionSatisfies(version, range);
    })
    .sort(compareSemver);
  return matching.at(-1) ?? null;
}

/**
 * @param {string[]} versions
 * @param {string} pinned
 */
export function newerPatchSameMajor(versions, pinned) {
  const pin = parseSemver(pinned);
  if (!pin) return null;
  const newer = versions
    .filter((version) => {
      const parsed = parseSemver(version);
      return (
        parsed &&
        parsed.major === pin.major &&
        compareSemver(parsed.raw, pin.raw) > 0
      );
    })
    .sort(compareSemver);
  return newer.at(-1) ?? null;
}

/**
 * @param {{ vulnerabilities?: Record<string, { severity?: string, via?: unknown[] }> }} report
 */
export function advisoriesByPackage(report) {
  const vulns = report?.vulnerabilities ?? {};
  const byName = new Map();
  for (const [name, entry] of Object.entries(vulns)) {
    const ids = [];
    for (const via of entry.via ?? []) {
      if (via && typeof via === "object" && "url" in via) {
        const id = advisoryIdFromUrl(String(via.url));
        if (id) ids.push(id);
      }
    }
    byName.set(name, {
      name,
      severity: entry.severity ?? "",
      advisoryIds: [...new Set(ids)],
    });
  }
  return byName;
}

/**
 * @param {Record<string, unknown>} lockfile
 * @param {string} packageName
 */
export function dependentRanges(lockfile, packageName) {
  const ranges = [];
  const packages = lockfile?.packages ?? {};
  for (const [path, entry] of Object.entries(packages)) {
    if (!entry || typeof entry !== "object") continue;
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      const deps = entry[field];
      if (!deps || typeof deps !== "object") continue;
      if (typeof deps[packageName] === "string") {
            ranges.push({
          from: path === "" ? "package.json" : path.replace(/^node_modules\//, ""),
          range: deps[packageName],
        });
      }
    }
  }
  return ranges;
}

/**
 * @param {Record<string, unknown>} lockfile
 * @param {string} packageName
 * @param {number | null} major
 */
export function installedOverrideVersion(lockfile, packageName, major) {
  const packages = lockfile?.packages ?? {};
  const versions = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (!entry || typeof entry !== "object") continue;
    if (path !== `node_modules/${packageName}` && !path.endsWith(`/node_modules/${packageName}`)) {
      continue;
    }
    if (typeof entry.version === "string") {
      const parsed = parseSemver(entry.version);
      if (major !== null && parsed && parsed.major !== major) continue;
      versions.push(entry.version);
    }
  }
  return [...new Set(versions)];
}

/**
 * @param {{
 *   overrides: Record<string, string>,
 *   lockfile: Record<string, unknown>,
 *   versionsByPackage: Record<string, string[]>,
 *   auditReport: { vulnerabilities?: Record<string, { severity?: string, via?: unknown[] }> },
 * }} input
 */
export function evaluateOverrides(input) {
  const advisoryByName = advisoriesByPackage(input.auditReport);
  const rows = [];

  for (const [key, pinned] of Object.entries(input.overrides ?? {})) {
    const parsed = parseOverrideKey(key);
    const versions = input.versionsByPackage[parsed.name] ?? [];
    const ranges = dependentRanges(input.lockfile, parsed.name);
    const without = [];
    for (const item of ranges) {
      const resolved = highestSatisfying(versions, item.range, parsed.major);
      if (resolved) without.push(resolved);
    }
    const uniqueWithout = [...new Set(without)].sort(compareSemver);
    const installed = installedOverrideVersion(
      input.lockfile,
      parsed.name,
      parsed.major,
    );
    const stillNeeded =
      uniqueWithout.length === 0 ||
      uniqueWithout.some((version) => version !== pinned);
    const advisory = advisoryByName.get(parsed.name);
    const newer = newerPatchSameMajor(versions, pinned);
    const vulnerable = Boolean(advisory);
    const stale = !stillNeeded || Boolean(newer);
    rows.push({
      key,
      name: parsed.name,
      pinned,
      installed: installed.join(", ") || pinned,
      withoutOverride: uniqueWithout.join(", ") || "unknown",
      stillNeeded,
      vulnerable,
      advisoryIds: advisory?.advisoryIds ?? [],
      newerPatch: newer,
      stale,
      needsYou: vulnerable || stale,
    });
  }

  return {
    rows,
    needsYou: rows.some((row) => row.needsYou),
  };
}

/**
 * @param {ReturnType<typeof evaluateOverrides>["rows"]} rows
 */
export function formatOverrideTable(rows) {
  const header = [
    "override",
    "pinned",
    "without override",
    "needed",
    "advisory",
    "newer patch",
  ];
  const lines = [header.join(" | ")];
  for (const row of rows) {
    lines.push(
      [
        row.key,
        row.pinned,
        row.withoutOverride,
        row.stillNeeded ? "yes" : "no",
        row.vulnerable ? row.advisoryIds.join(" ") || "yes" : "no",
        row.newerPatch ?? "no",
      ].join(" | "),
    );
  }
  return lines.join("\n");
}

/**
 * @param {ReturnType<typeof evaluateOverrides>} result
 */
export function overrideMorningLine(result) {
  const flagged = result.rows.filter((row) => row.needsYou);
  if (flagged.length === 0) return "";
  const parts = flagged.map((row) => {
    const reasons = [];
    if (row.vulnerable) {
      reasons.push(
        row.advisoryIds.length > 0
          ? `vulnerable ${row.advisoryIds.join(" ")}`
          : "vulnerable",
      );
    }
    if (!row.stillNeeded) reasons.push("no longer needed");
    if (row.newerPatch) reasons.push(`newer patch ${row.newerPatch}`);
    return `${row.key} ${row.pinned} (${reasons.join(", ")})`;
  });
  return `Override check: ${parts.join("; ")}.`;
}

function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function parseVersionsJson(stdout) {
  const trimmed = (stdout ?? "").trim();
  if (!trimmed) return [];
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  const jsonText =
    start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  try {
    const parsed = JSON.parse(jsonText);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(String).filter((version) => parseSemver(version));
  } catch {
    return [];
  }
}

function loadLocalVersions(packageName) {
  const offline = spawnSync(
    "npm",
    ["view", packageName, "versions", "--json", "--offline"],
    {
      encoding: "utf8",
      shell: process.platform === "win32",
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  const cached = parseVersionsJson(offline.stdout);
  if (cached.length > 0) {
    return cached;
  }
  // npm ci and npm audit already fetched packuments into the local cache.
  // --prefer-offline reads that cache and does not open a separate advisory API.
  const preferOffline = spawnSync(
    "npm",
    ["view", packageName, "versions", "--json", "--prefer-offline"],
    {
      encoding: "utf8",
      shell: process.platform === "win32",
      maxBuffer: 20 * 1024 * 1024,
    },
  );
  return parseVersionsJson(preferOffline.stdout);
}

function loadAuditReport() {
  const result = spawnSync("npm", ["audit", "--json"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  const stdout = result.stdout ?? "";
  if (!stdout.trim()) {
    throw new Error(result.stderr || "npm audit --json returned no output");
  }
  return JSON.parse(stdout);
}

function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url.toLowerCase() === pathToFileURL(entry).href.toLowerCase();
}

if (isDirectRun()) {
  const root = process.cwd();
  const pkg = loadJson(join(root, "package.json"));
  const lockfile = loadJson(join(root, "package-lock.json"));
  const overrides = pkg.overrides ?? {};
  const versionsByPackage = {};
  for (const key of Object.keys(overrides)) {
    const { name } = parseOverrideKey(key);
    if (!versionsByPackage[name]) {
      versionsByPackage[name] = loadLocalVersions(name);
    }
  }
  const result = evaluateOverrides({
    overrides,
    lockfile,
    versionsByPackage,
    auditReport: loadAuditReport(),
  });
  console.log(formatOverrideTable(result.rows));
  const line = overrideMorningLine(result);
  if (line) {
    console.log(line);
  } else {
    console.log("Override check: every pin is still needed, current, and clear of high advisories.");
  }
  const summaryPath = process.env[OVERRIDE_SUMMARY_PATH_ENV]?.trim();
  if (summaryPath) {
    writeFileSync(
      summaryPath,
      `${JSON.stringify({ ...result, line }, null, 2)}\n`,
    );
  }
}

export { advisoryIdFromUrl };
