/** Plain-language morning note. ZIP text stays on /owner and Discord, not in analytics. */

import {
  CLOUDFLARE_MORE_THAN_USUAL_LINE,
  describeCloudflareMorning,
  type CloudflareMorningFacts,
} from "@/lib/owner/cloudflare-morning";
import {
  formatBusinessCalendarDate,
  formatBusinessWeekday,
  readBusinessTimeZone,
} from "@/lib/business-time-zone";
import { PRICE_GRADUATION_GOOD_NIGHTS } from "@/lib/chain-price-graduation";
import { GROCERY_FILE_STORE_SOURCE_MESSAGE } from "@/lib/grocery-file-store-source";
import { OSM_OVERPASS_DISABLED_MESSAGE } from "@/lib/osm-food-retail-discovery";
import { readNoFlyerGraceNights } from "@/lib/weekly-ad-ingestion/weekly-ad-run-reasons";

export const MORNING_ZIP_BATCH = 3;
export const OUTSIDE_CHECK_CUTOFF_ENV = "YUM4LESS_OUTSIDE_CHECK_CUTOFF";
export const OUTSIDE_CHECK_CUTOFF_DEFAULT = "16:00";
export const MORNING_ZIP_ADDS_ENV = "YUM4LESS_MORNING_ZIP_ADDS";

export const LIVE_SMOKE_PIN = {
  latitude: 37.6085,
  longitude: -77.3739,
} as const;

export const LIVE_SMOKE_RADIUS_MILES = 8;

export type MorningCheckState = "passed" | "failed" | "not_reported";

export type ZipProbeOutcome =
  | "dinners"
  | "map-only"
  | "no-stores"
  | "failed"
  | "waiting";

export type MorningZipAddSkip =
  | "not-add-day"
  | "last-night"
  | "none-left"
  | "paused"
  | null;

/** Unset keeps morning ZIP adds on. The string 0 pauses them. */
export function morningZipAddsEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[MORNING_ZIP_ADDS_ENV]?.trim() !== "0";
}

const ZIP5 = /^\d{5}$/;

export function morningReportDate(
  now = new Date(),
  timeZone: string = readBusinessTimeZone(),
): string {
  return formatBusinessCalendarDate(now, timeZone);
}

export function morningWeekday(
  now = new Date(),
  timeZone: string = readBusinessTimeZone(),
): string {
  return formatBusinessWeekday(now, timeZone);
}

/** Even UTC day-numbers are add days. Neighbors of an add day are not. */
export function isMorningZipAddDay(reportDate: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(reportDate);
  if (!match) {
    return false;
  }
  const utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return Math.floor(utc / 86_400_000) % 2 === 0;
}

export function mergeOffZipCounts(
  groups: readonly { zipCode: string; storeCount: number }[][],
): { zipCode: string; storeCount: number }[] {
  const totals = new Map<string, number>();
  for (const group of groups) {
    for (const row of group) {
      const zipCode = row.zipCode.trim();
      if (!ZIP5.test(zipCode)) {
        continue;
      }
      totals.set(zipCode, Math.max(totals.get(zipCode) ?? 0, row.storeCount));
    }
  }
  return [...totals.entries()].map(([zipCode, storeCount]) => ({
    zipCode,
    storeCount,
  }));
}

export function pickMorningZipCandidates(input: {
  zipCodes: readonly string[];
  activeZipCodes: ReadonlySet<string>;
  alreadyAdded: ReadonlySet<string>;
  limit?: number;
}): string[] {
  const limit = input.limit ?? MORNING_ZIP_BATCH;
  return [...new Set(input.zipCodes.map((zipCode) => zipCode.trim()))]
    .filter(
      (zipCode) =>
        ZIP5.test(zipCode) &&
        !input.activeZipCodes.has(zipCode) &&
        !input.alreadyAdded.has(zipCode),
    )
    .sort((a, b) => a.localeCompare(b))
    .slice(0, limit);
}

export function judgeShopperProbe(input: {
  marketOk: boolean;
  storeCount: number;
  rankOk: boolean;
}): ZipProbeOutcome {
  if (!input.marketOk) {
    return "failed";
  }
  if (input.storeCount <= 0) {
    return "no-stores";
  }
  if (!input.rankOk) {
    return "failed";
  }
  return "map-only";
}

export function judgeShopperProbeWithDinners(input: {
  marketOk: boolean;
  storeCount: number;
  rankOk: boolean;
  dinnerCount: number;
}): ZipProbeOutcome {
  const base = judgeShopperProbe(input);
  if (base === "map-only" && input.dinnerCount > 0) {
    return "dinners";
  }
  return base;
}

export function judgeLiveSite(input: {
  homeOk: boolean;
  faqOk: boolean;
  marketOk: boolean;
  storeCount: number;
  rankOk: boolean;
}): MorningCheckState {
  if (
    input.homeOk &&
    input.faqOk &&
    input.marketOk &&
    input.storeCount > 0 &&
    input.rankOk
  ) {
    return "passed";
  }
  return "failed";
}

export type MorningChainPriceFact = {
  displayName: string;
  /** chain_registry id. Used to read nightly stats. */
  chainId?: string;
  admittedStore: boolean;
  saleSource: boolean;
  freshOfficialCount: number;
  freshFlyerCount: number;
  /** Last weekly-ad miss, from weekly_ad_flyer_hashes.price_miss_reason. */
  priceMissReason?: string | null;
  /** Sentence for a thin harvest, when the night recorded one. */
  thinReason?: string | null;
  /** Short fetch-failed text. No URL, token, or store id. */
  priceMissDetail?: string | null;
  /** Fresh rows divided by admitted stores, rounded. Absent when the store count is unknown. */
  rowsPerStore?: number;
  /** Shopper-ranked chain. Used only to name chains that have no store on file. */
  shopperRanked?: boolean;
  /** Catalog stores for this chain, including stores outside today's fence. */
  catalogStoreCount?: number;
  /** Fresh rows whose start is still in the future, divided by admitted stores. */
  startingLaterPerStore?: number;
  /** Tonight's scraped offers were mostly for an ad that has not started. */
  earlyAd?: boolean;
  /** False until this chain has priced a store on three nights. */
  priceGraduated?: boolean;
  pricedGoodNights?: number;
  /** Latest same-ad check listed a flyer for this parked chain. */
  flyerSeenAgain?: boolean;
  /** Latest same-ad check resolved a store for this parked locator chain. */
  storeLocatorResolved?: boolean;
};

const CHAIN_PRICE_EXCEPTION_LINE =
  /^(.+?) (?:has no prices from the last day|flyer not yet published|store was not found|flyer fetch failed|flyer had no unit prices|weekly ad page was thin)\.$/;
const COVERAGE_DROP_LINE = /^(.+) has (\d+) rows per store, down from (\d+)\.$/;
const ROWS_PER_STORE_LINE = /^Rows per store: (.+)\.$/;
export const MORNING_COVERAGE_DROP_RATIO_DEFAULT = 0.5;
export const MORNING_DROP_ALERT_SHARE_DEFAULT = 0.3;
export const COVERAGE_BASELINE_MORNINGS = 7;
/** Marks a census that counted only rows a shopper can see. Older rows lack it. */
export const SHOPPER_WINDOW_BASELINE_KEY = "_shopperWindow";
const COVERAGE_DROP_AGAIN_LINE = "Price rows per store are down again.";
const THIN_PAGE_LINE = /^(.+?) weekly ad page was thin\.(?: .*)?$/;
const THIN_PAGE_AGAIN_LINE = /^(.+) weekly ad page was thin again\.$/;
const ROWS_FELL_LINE = /^(.+) fell from (\d+) to (\d+) rows per store\.$/;
const MATCHED_FELL_LINE = /^(.+) matched ingredients fell from (\d+) to (\d+)\.$/;
const CHAIN_PRICE_REPEAT_LINE =
  /^\d+ of \d+ chains? (?:is|are) missing prices from the last day again\.$/;

export function previousMorningReportDate(reportDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(reportDate);
  if (!match) {
    return null;
  }
  const utc = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return new Date(utc - 86_400_000).toISOString().slice(0, 10);
}

export const RECIPE_IMPORT_DID_NOT_FINISH = "Recipe import did not finish.";

/** A missed import stays informational until this many mornings in a row. */
export const RECIPE_IMPORT_NEEDS_YOU_MORNINGS_DEFAULT = 3;

const RECIPE_IMPORT_STREAK_LINE = /^Recipe import has missed \d+ mornings\.$/;

/** How many newest-first notes already contain the recipe-import line, stopping at the first that does not. */
export function countConsecutiveRecipeImportMisses(
  bodiesNewestFirst: readonly string[],
): number {
  let count = 0;
  for (const body of bodiesNewestFirst) {
    if (!body.includes(RECIPE_IMPORT_DID_NOT_FINISH)) {
      break;
    }
    count += 1;
  }
  return count;
}

/**
 * The information line every miss. Needs you only after the streak reaches the setting.
 * The streak sentence is what a later rewrite still treats as Needs you.
 */
export function describeRecipeImport(input: {
  failedToday: boolean;
  priorConsecutiveMisses: number;
  threshold: number;
}): { lines: string[]; needsAttention: boolean } {
  if (!input.failedToday) {
    return { lines: [], needsAttention: false };
  }
  const threshold = input.threshold >= 1
    ? input.threshold
    : RECIPE_IMPORT_NEEDS_YOU_MORNINGS_DEFAULT;
  const streak = input.priorConsecutiveMisses + 1;
  const lines = [RECIPE_IMPORT_DID_NOT_FINISH];
  const needsAttention = streak >= threshold;
  if (needsAttention) {
    lines.push(`Recipe import has missed ${streak} mornings.`);
  }
  return { lines, needsAttention };
}

/** True when the recipe import failed or was recorded as a non-fatal miss. */
export function recipeImportDidNotFinish(
  jobs: readonly { kind: string; status: string; lastError: string | null }[] | null,
): boolean {
  const job = jobs?.find((item) => item.kind === "themealdb-from-sales");
  if (!job) {
    return false;
  }
  if (job.status === "failed") {
    return true;
  }
  return Boolean(job.lastError?.trim());
}

/** Why an add morning turned nothing on. Not an add day stays on its own sentence. */
export function describeAddSkipLine(input: {
  addDay: boolean;
  addedCount: number;
  addSkipped: MorningZipAddSkip;
  addErrors: readonly string[];
}): string | null {
  if (
    !input.addDay ||
    input.addedCount > 0 ||
    input.addSkipped === "not-add-day" ||
    input.addSkipped === "paused"
  ) {
    return null;
  }
  if (input.addSkipped === "last-night") {
    return "add skipped: last night did not finish.";
  }
  if (input.addSkipped === "none-left") {
    return "add skipped: no areas left.";
  }
  const error = input.addErrors.find((line) => line.trim());
  if (error) {
    return `add skipped: ${error.trim()}`;
  }
  return null;
}

/** The per-chain sentence. A stored miss reason replaces the generic "has no prices" line. */
export function chainPriceExceptionSentence(chain: {
  displayName: string;
  priceMissReason?: string | null;
}): string {
  const name = chain.displayName.trim();
  switch (chain.priceMissReason) {
    case "flyer-not-published":
      return `${name} flyer not yet published.`;
    case "no-store":
      return `${name} store was not found.`;
    case "fetch-failed":
      return `${name} flyer fetch failed.`;
    case "no-unit-prices":
      return `${name} flyer had no unit prices.`;
    case "thin-page":
      return `${name} weekly ad page was thin.`;
    default:
      return `${name} has no prices from the last day.`;
  }
}

export function thinPageSentence(name: string, reason?: string | null): string {
  const detail = reason?.trim();
  if (!detail) {
    return `${name} weekly ad page was thin.`;
  }
  return `${name} weekly ad page was thin. ${detail}`;
}

export function fetchFailedSentence(name: string, detail?: string | null): string {
  const text = detail?.trim();
  if (!text) {
    return `${name} flyer fetch failed.`;
  }
  return `${name} flyer fetch failed. ${text}`;
}

/**
 * Names a chain whose turn failed. A chain with no fresh rows already has the
 * short sentence in the price list, so this adds a line only when a short
 * reason exists or the chain still has rows.
 */
export function fetchFailedNoteLines(
  chains: readonly MorningChainPriceFact[] | undefined,
): string[] {
  if (!chains) {
    return [];
  }
  return chains.flatMap((chain) => {
    if (chain.shopperRanked === false) {
      return [];
    }
    if (chain.priceMissReason !== "fetch-failed") {
      return [];
    }
    const name = chain.displayName.trim();
    const detail = chain.priceMissDetail?.trim();
    const fresh = chain.freshOfficialCount + chain.freshFlyerCount;
    if (detail) {
      return [fetchFailedSentence(name, detail)];
    }
    if (fresh > 0) {
      return [`${name} flyer fetch failed.`];
    }
    return [];
  });
}

export function readMorningCoverageDropRatio(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.YUM4LESS_MORNING_COVERAGE_DROP_RATIO?.trim();
  if (!raw) {
    return MORNING_COVERAGE_DROP_RATIO_DEFAULT;
  }
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) {
    return parsed;
  }
  return MORNING_COVERAGE_DROP_RATIO_DEFAULT;
}

function quoteRowsPerStoreName(name: string): string {
  if (!/[",]/.test(name)) {
    return name;
  }
  return `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** The census line. A name that contains a comma is quoted so the reader can round-trip it. */
export function formatRowsPerStoreCensus(
  counts: Readonly<Record<string, number>>,
): string | null {
  const parts = Object.entries(counts)
    .map(([name, rows]) => ({ name: name.trim(), rows }))
    .filter((part) => part.name && Number.isFinite(part.rows))
    .sort((left, right) => left.name.localeCompare(right.name));
  if (parts.length === 0) {
    return null;
  }
  return `Rows per store: ${parts
    .map((part) => `${quoteRowsPerStoreName(part.name)} ${part.rows}`)
    .join(", ")}.`;
}

export function parseRowsPerStoreCensus(line: string): Record<string, number> | null {
  const match = ROWS_PER_STORE_LINE.exec(line.trim());
  if (!match?.[1]) {
    return null;
  }
  const body = match[1];
  const counts: Record<string, number> = {};
  let index = 0;
  while (index < body.length) {
    while (body[index] === " " || body[index] === ",") {
      index += 1;
    }
    if (index >= body.length) {
      break;
    }
    let name: string;
    if (body[index] === '"') {
      index += 1;
      let raw = "";
      while (index < body.length && body[index] !== '"') {
        if (body[index] === "\\" && index + 1 < body.length) {
          raw += body[index + 1];
          index += 2;
          continue;
        }
        raw += body[index];
        index += 1;
      }
      if (body[index] === '"') {
        index += 1;
      }
      name = raw.trim();
      const countMatch = /^ (\d+)/.exec(body.slice(index));
      if (!name || !countMatch) {
        break;
      }
      counts[name] = Number(countMatch[1]);
      index += countMatch[0].length;
      continue;
    }
    const nextComma = body.indexOf(", ", index);
    const chunk = body.slice(index, nextComma === -1 ? undefined : nextComma);
    const item = /^(.*) (\d+)$/.exec(chunk);
    if (!item?.[1]) {
      break;
    }
    counts[item[1]] = Number(item[2]);
    index = nextComma === -1 ? body.length : nextComma + 2;
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

export function rowsPerStoreInNote(body: string): Record<string, number> | null {
  const line = body
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => ROWS_PER_STORE_LINE.test(entry));
  if (!line) {
    return null;
  }
  return parseRowsPerStoreCensus(line);
}

/**
 * Highest rows per store for each chain in the newest saved mornings.
 * One low morning does not replace a higher count still inside the window.
 */
export function coverageHighBaseline(
  censusesNewestFirst: readonly (Readonly<Record<string, number>> | null | undefined)[],
  mornings: number = COVERAGE_BASELINE_MORNINGS,
): Record<string, number> | null {
  const window = censusesNewestFirst
    .slice(0, mornings)
    .filter((census): census is Readonly<Record<string, number>> => Boolean(census));
  if (window.length === 0) {
    return null;
  }
  const baseline: Record<string, number> = {};
  for (const census of window) {
    for (const [name, rows] of Object.entries(census)) {
      if (!name.trim() || name.startsWith("_") || !Number.isFinite(rows) || rows <= 0) {
        continue;
      }
      baseline[name] = Math.max(baseline[name] ?? 0, rows);
    }
  }
  return Object.keys(baseline).length > 0 ? baseline : null;
}

export function withShopperWindowBaseline(
  counts: Record<string, number> | null,
): Record<string, number> | null {
  if (!counts) {
    return null;
  }
  return { ...counts, [SHOPPER_WINDOW_BASELINE_KEY]: 1 };
}

/**
 * Highest shopper-visible rows per store in the saved mornings.
 * Censuses saved before that count existed are left out, so the first mornings
 * after the change are not compared with the older, higher numbers.
 */
export function readMorningDropAlertShare(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.YUM4LESS_MORNING_DROP_ALERT_SHARE?.trim();
  if (!raw) {
    return MORNING_DROP_ALERT_SHARE_DEFAULT;
  }
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) {
    return parsed;
  }
  return MORNING_DROP_ALERT_SHARE_DEFAULT;
}

/** The newest saved census, and only when that census counted shopper-visible rows. */
export function previousMarkedShopperCensus(
  newestFirst: readonly (Readonly<Record<string, number>> | null | undefined)[],
): Record<string, number> | null {
  const newest = newestFirst[0];
  if (!newest || newest[SHOPPER_WINDOW_BASELINE_KEY] !== 1) {
    return null;
  }
  return { ...newest };
}

export function rowsPerStoreFellLines(input: {
  chains: readonly {
    displayName: string;
    rowsPerStore?: number;
    shopperRanked?: boolean;
  }[];
  previous: Readonly<Record<string, number>> | null;
  share: number;
}): string[] {
  if (!input.previous) {
    return [];
  }
  return input.chains.flatMap((chain) => {
    if (chain.shopperRanked !== true) {
      return [];
    }
    const name = chain.displayName.trim();
    const today = chain.rowsPerStore;
    const previous = input.previous?.[name];
    if (typeof today !== "number" || typeof previous !== "number" || previous <= 0) {
      return [];
    }
    if (!(today < previous * (1 - input.share))) {
      return [];
    }
    return [`${name} fell from ${previous} to ${today} rows per store.`];
  });
}

export function noFlyerGraceSentence(name: string, nights: number, limit: number): string {
  return `${name}: no flyer published last night (night ${nights} of ${limit}, not counted as a failure).`;
}

export function noFlyerOverGraceSentence(name: string, nights: number): string {
  return `${name} has had no flyer for ${nights} nights.`;
}

export function earlyAdSentence(name: string): string {
  return `${name} posted next week's ad early; matched counts compared again once it starts.`;
}

export function matchedIngredientFellLines(input: {
  chains: readonly {
    chainId?: string;
    displayName: string;
    shopperRanked?: boolean;
    earlyAd?: boolean;
  }[];
  today: Readonly<Record<string, number>> | null;
  previous: Readonly<Record<string, number>> | null;
  share: number;
  /** Chains whose matched count is not compared tonight. */
  skipChainIds?: ReadonlySet<string>;
}): string[] {
  if (!input.today || !input.previous) {
    return [];
  }
  return input.chains.flatMap((chain) => {
    if (chain.shopperRanked !== true || !chain.chainId) {
      return [];
    }
    if (chain.earlyAd || input.skipChainIds?.has(chain.chainId)) {
      return [];
    }
    const today = input.today?.[chain.chainId];
    const previous = input.previous?.[chain.chainId];
    if (typeof today !== "number" || typeof previous !== "number" || previous <= 0) {
      return [];
    }
    if (!(today < previous * (1 - input.share))) {
      return [];
    }
    return [`${chain.displayName.trim()} matched ingredients fell from ${previous} to ${today}.`];
  });
}

export function shopperWindowBaselineHigh(
  censusesNewestFirst: readonly (Readonly<Record<string, number>> | null | undefined)[],
  mornings: number = COVERAGE_BASELINE_MORNINGS,
): Record<string, number> | null {
  const marked = censusesNewestFirst.filter(
    (census) => census?.[SHOPPER_WINDOW_BASELINE_KEY] === 1,
  );
  return coverageHighBaseline(marked, mornings);
}

export function thinPageNamesInNote(body: string): string[] {
  return body.split("\n").flatMap((line) => {
    const match = THIN_PAGE_LINE.exec(line.trim());
    return match?.[1] ? [match[1]] : [];
  });
}

/**
 * Yesterday's comparison baseline. A down-from line keeps the higher count
 * so a chain that stays low is still under half on the next morning.
 */
export function coverageBaselineInNote(body: string): Record<string, number> | null {
  const census = rowsPerStoreInNote(body);
  if (!census) {
    return null;
  }
  const baseline = { ...census };
  for (const line of body.split("\n")) {
    const match = COVERAGE_DROP_LINE.exec(line.trim());
    if (match?.[1]) {
      baseline[match[1]] = Number(match[3]);
    }
  }
  return baseline;
}

export function coverageDropNamesInNote(body: string): string[] {
  return body.split("\n").flatMap((line) => {
    const match = COVERAGE_DROP_LINE.exec(line.trim());
    return match?.[1] ? [match[1]] : [];
  });
}

function startingLaterSentence(
  chains: readonly { displayName: string; startingLaterPerStore?: number }[],
): string | null {
  const parts = chains
    .map((chain) => ({
      name: chain.displayName.trim(),
      rows: chain.startingLaterPerStore,
    }))
    .filter(
      (part): part is { name: string; rows: number } =>
        Boolean(part.name) && typeof part.rows === "number" && part.rows > 0,
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  if (parts.length === 0) {
    return null;
  }
  return `Starting later this week: ${parts
    .map((part) => `${part.name} ${part.rows}`)
    .join(", ")}.`;
}

function noStoreOnFileSentence(
  chains: readonly {
    displayName: string;
    shopperRanked?: boolean;
    catalogStoreCount?: number;
  }[],
): string | null {
  const names = chains
    .filter(
      (chain) =>
        chain.shopperRanked === true &&
        chain.catalogStoreCount === 0 &&
        chain.displayName.trim(),
    )
    .map((chain) => chain.displayName.trim())
    .sort((left, right) => left.localeCompare(right));
  if (names.length === 0) {
    return null;
  }
  if (names.length === 1) {
    return `${names[0]} has no store on file.`;
  }
  if (names.length === 2) {
    return `${names[0]} and ${names[1]} have no store on file.`;
  }
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]} have no store on file.`;
}

function rowsPerStoreCensusLine(
  chains: readonly { displayName: string; rowsPerStore?: number }[],
): string | null {
  const counts: Record<string, number> = {};
  for (const chain of chains) {
    if (typeof chain.rowsPerStore !== "number") {
      continue;
    }
    const name = chain.displayName.trim();
    if (name) {
      counts[name] = chain.rowsPerStore;
    }
  }
  return formatRowsPerStoreCensus(counts);
}

export function chainPriceExceptionsInNote(body: string): string[] {
  return body.split("\n").flatMap((line) => {
    const match = CHAIN_PRICE_EXCEPTION_LINE.exec(line.trim());
    return match?.[1] ? [match[1]] : [];
  });
}

function isParkedMorningChain(chain: MorningChainPriceFact): boolean {
  return chain.shopperRanked === false;
}

/** Parked chains stay off the missing-price count. A fresh flyer is its own line. */
export function newChainGraduationSentence(
  chain: Pick<
    MorningChainPriceFact,
    "displayName" | "shopperRanked" | "priceGraduated" | "pricedGoodNights"
  >,
): string | null {
  if (chain.shopperRanked !== true || chain.priceGraduated !== false) {
    return null;
  }
  const name = chain.displayName.trim();
  if (!name) {
    return null;
  }
  const nights = chain.pricedGoodNights ?? 0;
  if (nights <= 0) {
    return `${name}: not priced yet (new chain, 0 of ${PRICE_GRADUATION_GOOD_NIGHTS} good nights)`;
  }
  return `${name}: new chain, ${nights} of ${PRICE_GRADUATION_GOOD_NIGHTS} good nights`;
}

function newChainGraduationLines(
  chains: readonly MorningChainPriceFact[],
): string[] {
  return chains.flatMap((chain) => {
    const line = newChainGraduationSentence(chain);
    return line ? [line] : [];
  });
}

function isUngraduatedShopperChain(chain: MorningChainPriceFact): boolean {
  return chain.shopperRanked === true && chain.priceGraduated === false;
}

export function parkedMorningChainLines(
  chains: readonly MorningChainPriceFact[],
): string[] {
  const parked = chains.filter(
    (chain) =>
      isParkedMorningChain(chain) &&
      chain.admittedStore &&
      chain.saleSource &&
      chain.displayName.trim(),
  );
  const flyerAgain = (chain: MorningChainPriceFact) =>
    chain.freshFlyerCount > 0 || chain.flyerSeenAgain === true;
  const quietNames = parked
    .filter(
      (chain) =>
        chain.freshOfficialCount + chain.freshFlyerCount <= 0 &&
        !chain.flyerSeenAgain &&
        !chain.storeLocatorResolved,
    )
    .map((chain) => chain.displayName.trim())
    .sort((left, right) => left.localeCompare(right));
  const backOn = parked
    .filter((chain) => flyerAgain(chain))
    .map(
      (chain) =>
        `${chain.displayName.trim()} has a Flipp ad again — consider turning it back on.`,
    )
    .sort((left, right) => left.localeCompare(right));
  const storesAgain = parked
    .filter((chain) => chain.storeLocatorResolved === true && !flyerAgain(chain))
    .map(
      (chain) =>
        `${chain.displayName.trim()} resolves stores again — consider turning it back on.`,
    )
    .sort((left, right) => left.localeCompare(right));
  return [
    ...(quietNames.length > 0 ? [`Parked (map only): ${quietNames.join(", ")}.`] : []),
    ...backOn,
    ...storesAgain,
  ];
}

export function describeMorningChainPrices(input: {
  chains: readonly MorningChainPriceFact[];
  priorExceptionNames: readonly string[] | null;
  previousRowsPerStore?: Readonly<Record<string, number>> | null;
  priorCoverageDropNames?: readonly string[] | null;
  /** Chains whose previous note already said the weekly ad page was thin. */
  priorThinPageNames?: readonly string[] | null;
  coverageDropRatio?: number;
  previousMorningRowsPerStore?: Readonly<Record<string, number>> | null;
  matchedToday?: Readonly<Record<string, number>> | null;
  matchedPrevious?: Readonly<Record<string, number>> | null;
  dropAlertShare?: number;
  /** Consecutive no-flyer nights ending today, by chain id. */
  noFlyerNights?: Readonly<Record<string, number>>;
  /** Nights that stay informational. Default is YUM4LESS_NO_FLYER_GRACE_NIGHTS. */
  noFlyerGraceNights?: number;
}): {
  lines: string[];
  needsAttention: boolean;
  exceptionNames: string[];
  counted: number;
} {
  const parkedLines = parkedMorningChainLines(input.chains);
  const graduationLines = newChainGraduationLines(input.chains);
  const counted = input.chains.filter(
    (chain) =>
      chain.admittedStore &&
      chain.saleSource &&
      chain.displayName.trim() &&
      !isParkedMorningChain(chain) &&
      !isUngraduatedShopperChain(chain),
  );
  if (counted.length === 0) {
    return {
      lines: [...graduationLines, ...parkedLines],
      needsAttention: false,
      exceptionNames: [],
      counted: 0,
    };
  }

  const graceLimit = input.noFlyerGraceNights ?? readNoFlyerGraceNights();
  const noFlyerNightsOf = (chain: MorningChainPriceFact) =>
    chain.chainId ? (input.noFlyerNights?.[chain.chainId] ?? 0) : 0;
  const noFlyer = counted.filter((chain) => noFlyerNightsOf(chain) > 0);
  const noFlyerWithoutPrices = new Set(
    noFlyer.filter((chain) => chain.freshOfficialCount + chain.freshFlyerCount <= 0),
  );
  const summary = counted.filter((chain) => !noFlyerWithoutPrices.has(chain));
  const graceLimitReached = noFlyer.flatMap((chain) => {
    const nights = noFlyerNightsOf(chain);
    const name = chain.displayName.trim();
    if (nights > graceLimit) {
      return [{ line: noFlyerOverGraceSentence(name, nights), needsYou: true }];
    }
    return [{ line: noFlyerGraceSentence(name, nights, graceLimit), needsYou: false }];
  });
  const graceLines = graceLimitReached.map((item) => item.line);
  const graceNeedsYou = graceLimitReached.some((item) => item.needsYou);
  const skipMatched = new Set(
    noFlyer
      .map((chain) => chain.chainId)
      .filter((chainId): chainId is string => Boolean(chainId)),
  );

  if (summary.length === 0) {
    return {
      lines: [...graduationLines, ...graceLines, ...parkedLines],
      needsAttention: graceNeedsYou,
      exceptionNames: [],
      counted: 0,
    };
  }

  const exceptions = summary.filter(
    (chain) => chain.freshOfficialCount + chain.freshFlyerCount <= 0,
  );
  const exceptionNames = exceptions.map((chain) => chain.displayName.trim());
  const prior = input.priorExceptionNames;
  const repeated = prior
    ? exceptionNames.filter((name) => prior.includes(name))
    : [];
  const ratio = input.coverageDropRatio ?? MORNING_COVERAGE_DROP_RATIO_DEFAULT;
  const previousRows = input.previousRowsPerStore;
  const drops = previousRows
    ? summary.flatMap((chain) => {
        const name = chain.displayName.trim();
        const today = chain.rowsPerStore;
        const previous = previousRows[name];
        if (typeof today !== "number" || typeof previous !== "number" || previous <= 0) {
          return [];
        }
        if (!(today < previous * ratio)) {
          return [];
        }
        return [`${name} has ${today} rows per store, down from ${previous}.`];
      })
    : [];
  const dropNames = drops.flatMap((line) => {
    const match = COVERAGE_DROP_LINE.exec(line);
    return match?.[1] ? [match[1]] : [];
  });
  const priorDrops = input.priorCoverageDropNames;
  const repeatedDrops = priorDrops
    ? dropNames.filter((name) => priorDrops.includes(name))
    : [];
  const thinWithRows = summary.filter(
    (chain) =>
      chain.priceMissReason === "thin-page" &&
      chain.freshOfficialCount + chain.freshFlyerCount > 0,
  );
  const thinNames = thinWithRows.map((chain) => chain.displayName.trim());
  const priorThin = input.priorThinPageNames;
  const repeatedThin = priorThin
    ? thinNames.filter((name) => priorThin.includes(name))
    : [];
  const dropAlertShare = input.dropAlertShare ?? MORNING_DROP_ALERT_SHARE_DEFAULT;
  const fell = rowsPerStoreFellLines({
    chains: summary,
    previous: input.previousMorningRowsPerStore ?? null,
    share: dropAlertShare,
  });
  const matchedFell = matchedIngredientFellLines({
    chains: summary,
    today: input.matchedToday ?? null,
    previous: input.matchedPrevious ?? null,
    share: dropAlertShare,
    skipChainIds: skipMatched,
  });
  const census = rowsPerStoreCensusLine(summary);
  const laterLine = startingLaterSentence(summary);
  const earlyLines = summary
    .filter((chain) => chain.earlyAd === true)
    .map((chain) => earlyAdSentence(chain.displayName.trim()));
  const noStoreLine = noStoreOnFileSentence(input.chains);
  const extra = [
    ...thinWithRows.map((chain) =>
      thinPageSentence(chain.displayName.trim(), chain.thinReason),
    ),
    ...repeatedThin.map((name) => `${name} weekly ad page was thin again.`),
    ...drops,
    ...fell,
    ...matchedFell,
    ...earlyLines,
    ...(repeatedDrops.length > 0 ? [COVERAGE_DROP_AGAIN_LINE] : []),
    ...(census ? [census] : []),
    ...(laterLine ? [laterLine] : []),
    ...(noStoreLine ? [noStoreLine] : []),
  ];
  const dropNeedsYou = repeatedDrops.length > 0;
  const thinNeedsYou = repeatedThin.length > 0;
  const fellNeedsYou = fell.length > 0 || matchedFell.length > 0;

  if (exceptionNames.length === 0) {
    const count = summary.length;
    const noun = count === 1 ? "chain" : "chains";
    const verb = count === 1 ? "has" : "have";
    return {
      lines: [
        `All ${count} ${noun} ${verb} prices from the last day.`,
        ...extra,
        ...graduationLines,
        ...graceLines,
        ...parkedLines,
      ],
      needsAttention: dropNeedsYou || thinNeedsYou || fellNeedsYou || graceNeedsYou,
      exceptionNames: [],
      counted: count,
    };
  }

  const missing = exceptionNames.length;
  const total = summary.length;
  const verb = missing === 1 ? "is" : "are";
  const again = repeated.length > 0 ? " again" : "";
  return {
    lines: [
      ...exceptions.map((chain) => chainPriceExceptionSentence(chain)),
      `${missing} of ${total} ${total === 1 ? "chain" : "chains"} ${verb} missing prices from the last day${again}.`,
      ...extra,
      ...graduationLines,
      ...graceLines,
      ...parkedLines,
    ],
    needsAttention:
      repeated.length > 0 || dropNeedsYou || thinNeedsYou || fellNeedsYou || graceNeedsYou,
    exceptionNames,
    counted: total,
  };
}

export type MorningReportInput = {
  weekday: string;
  codeTests: MorningCheckState;
  siteCheck: MorningCheckState;
  lastNightOk: boolean;
  pricesFresh: boolean;
  addDay: boolean;
  addedZipCodes: readonly string[];
  addSkipped: MorningZipAddSkip;
  addErrors: readonly string[];
  zipResults: readonly { zipCode: string; outcome: ZipProbeOutcome }[];
  nearbyLeft: boolean;
  discordConfigured: boolean;
  chainsWithoutSaleSource?: readonly string[];
  /** Per-chain price facts. When set, they replace the single freshness sentence. */
  chainPrices?: readonly MorningChainPriceFact[];
  /**
   * Chain display names whose price load failed. A failed or partial load
   * must not fall back to "Prices are from the last day."
   */
  chainPriceLoadFailedNames?: readonly string[];
  /** Info line when some chains re-saw the same flyer without new prices. */
  unchangedAdLine?: string;
  /**
   * Exception names from the previous morning note.
   * Null means that note does not exist.
   */
  priorChainPriceExceptions?: readonly string[] | null;
  /** Rows per store parsed from the previous morning note. Null when that note has no census line. */
  previousRowsPerStore?: Readonly<Record<string, number>> | null;
  /** Chains whose previous note already had a down-from line. */
  priorCoverageDropNames?: readonly string[] | null;
  /** Chains whose previous note already said the weekly ad page was thin. */
  priorThinPageNames?: readonly string[] | null;
  /** A chain is down when today's rows per store are under this fraction of yesterday. Default 0.5. */
  coverageDropRatio?: number;
  previousMorningRowsPerStore?: Readonly<Record<string, number>> | null;
  matchedToday?: Readonly<Record<string, number>> | null;
  matchedPrevious?: Readonly<Record<string, number>> | null;
  dropAlertShare?: number;
  noFlyerNights?: Readonly<Record<string, number>>;
  noFlyerGraceNights?: number;
  cloudflare?: CloudflareMorningFacts;
  /** Night Overpass was skipped on purpose. Informational; does not set Needs you. */
  storeLookupTurnedOff?: boolean;
  /** Grocery file is the store source, so the turned-off sentence is the wrong one. */
  groceryFileIsStoreSource?: boolean;
  /** Recipe import missed. Informational until the streak reaches the setting. */
  recipeImportFailed?: boolean;
  /** Mornings immediately before today that already had the recipe-import line. */
  recipeImportPriorMisses?: number;
  /** Consecutive misses before Needs you. Defaults to 3. */
  recipeImportNeedsYouAfter?: number;
  /**
   * Today's outside check is not in yet, and the cutoff has not passed.
   * The note may show the last known result. That does not set Needs you.
   */
  outsideCheckPending?: boolean;
  codeTestsLine?: string;
  siteCheckLine?: string;
  /** Outside-check detail: failing step, and for audit the package and advisory. */
  codeTestsDetail?: string;
  /** Stale or vulnerable npm override line. Sets Needs you. */
  overrideLine?: string;
  /** Latest same-ad check. Informational. Does not set Needs you. */
  sameAdLines?: readonly string[];
  /** Last night's ad-group outcomes. Informational. Does not set Needs you. */
  adGroupLines?: readonly string[];
  /** Active-ZIP invariant lines. N > 0 on the outside-ZIP price count sets Needs you. */
  scopeInvariantLines?: readonly string[];
  scopeInvariantNeedsYou?: boolean;
};

export function composeMorningReport(input: MorningReportInput): {
  body: string;
  needsAttention: boolean;
} {
  const lines: string[] = [`${input.weekday} morning`];
  lines.push(
    input.codeTestsLine ?? codeLine(input.codeTests, input.codeTestsDetail),
  );
  lines.push(input.siteCheckLine ?? siteLine(input.siteCheck));
  if (input.overrideLine?.trim()) {
    lines.push(input.overrideLine.trim());
  }
  lines.push(
    input.lastNightOk ? "Last night finished." : "Last night did not finish.",
  );
  lines.push(...fetchFailedNoteLines(input.chainPrices));
  const recipeImport = describeRecipeImport({
    failedToday: input.recipeImportFailed === true,
    priorConsecutiveMisses: input.recipeImportPriorMisses ?? 0,
    threshold: input.recipeImportNeedsYouAfter ?? RECIPE_IMPORT_NEEDS_YOU_MORNINGS_DEFAULT,
  });
  lines.push(...recipeImport.lines);
  const loadFailedNames = (input.chainPriceLoadFailedNames ?? [])
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  const describedPrices = input.chainPrices
    ? describeMorningChainPrices({
        chains: input.chainPrices,
        priorExceptionNames: input.priorChainPriceExceptions ?? null,
        previousRowsPerStore: input.previousRowsPerStore ?? null,
        priorCoverageDropNames: input.priorCoverageDropNames ?? null,
        priorThinPageNames: input.priorThinPageNames ?? null,
        coverageDropRatio: input.coverageDropRatio,
        previousMorningRowsPerStore: input.previousMorningRowsPerStore ?? null,
        matchedToday: input.matchedToday ?? null,
        matchedPrevious: input.matchedPrevious ?? null,
        dropAlertShare: input.dropAlertShare,
        noFlyerNights: input.noFlyerNights,
        noFlyerGraceNights: input.noFlyerGraceNights,
      })
    : null;
  const priceGapNeedsYou =
    loadFailedNames.length > 0
      ? true
      : describedPrices && describedPrices.lines.length > 0
        ? describedPrices.needsAttention
        : !input.pricesFresh;
  if (loadFailedNames.length > 0) {
    for (const name of loadFailedNames) {
      lines.push(`${name} couldn't load.`);
    }
  }
  if (describedPrices && describedPrices.lines.length > 0) {
    lines.push(...describedPrices.lines);
  } else if (loadFailedNames.length === 0) {
    lines.push(
      input.pricesFresh
        ? "Prices are from the last day."
        : "Prices are not from the last day.",
    );
  }
  if (input.unchangedAdLine?.trim()) {
    lines.push(input.unchangedAdLine.trim());
  }

  for (const line of input.adGroupLines ?? []) {
    if (line.trim()) {
      lines.push(line);
    }
  }

  if (input.addedZipCodes.length > 0) {
    const count = input.addedZipCodes.length;
    lines.push(
      `Added ${count} ${count === 1 ? "area" : "areas"}. They will be checked after tonight.`,
    );
  } else if (input.addSkipped === "paused") {
    lines.push("Adds are paused.");
  } else if (input.addSkipped === "none-left") {
    lines.push("No surrounding areas are left to add.");
  } else if (input.addSkipped === "last-night") {
    lines.push("No new areas were added.");
  } else if (input.addSkipped === "not-add-day") {
    lines.push("No new areas today.");
  }

  const addSkipLine = describeAddSkipLine({
    addDay: input.addDay,
    addedCount: input.addedZipCodes.length,
    addSkipped: input.addSkipped,
    addErrors: input.addErrors,
  });
  if (addSkipLine) {
    lines.push(addSkipLine);
  }

  for (const error of input.addErrors) {
    lines.push(error);
  }

  const zipLine = summarizeZipResults(input.zipResults);
  if (zipLine) {
    lines.push(zipLine);
  }

  if (input.addDay && input.addSkipped !== "none-left" && input.nearbyLeft) {
    lines.push("Surrounding areas are still left.");
  }

  for (const chainName of input.chainsWithoutSaleSource ?? []) {
    const name = chainName.trim();
    if (name) {
      lines.push(`${name} has no sale source.`);
    }
  }

  const cloudflare = input.cloudflare
    ? describeCloudflareMorning(input.cloudflare)
    : null;
  if (cloudflare) {
    lines.push(...cloudflare.lines);
  }

  if (!input.discordConfigured) {
    lines.push("Discord was not sent. The morning webhook is not set.");
  }

  for (const line of input.sameAdLines ?? []) {
    if (line.trim()) {
      lines.push(line);
    }
  }

  for (const line of input.scopeInvariantLines ?? []) {
    if (line.trim()) {
      lines.push(line);
    }
  }

  if (input.groceryFileIsStoreSource) {
    lines.push(GROCERY_FILE_STORE_SOURCE_MESSAGE);
  } else if (input.storeLookupTurnedOff) {
    lines.push(OSM_OVERPASS_DISABLED_MESSAGE);
  }

  const outsideNeedsYou =
    input.outsideCheckPending !== true &&
    (input.codeTests !== "passed" || input.siteCheck !== "passed");
  const needsAttention =
    outsideNeedsYou ||
    !input.lastNightOk ||
    priceGapNeedsYou ||
    input.addSkipped === "last-night" ||
    input.addSkipped === "none-left" ||
    (input.chainsWithoutSaleSource?.length ?? 0) > 0 ||
    input.addErrors.length > 0 ||
    recipeImport.needsAttention ||
    input.zipResults.some((row) => row.outcome === "failed") ||
    !input.discordConfigured ||
    cloudflare?.needsAttention === true ||
    input.scopeInvariantNeedsYou === true ||
    (input.adGroupLines ?? []).some((line) =>
      /no flyer listed|listed no flyer/i.test(line),
    ) ||
    (input.sameAdLines ?? []).some((line) => /rotation overdue/i.test(line)) ||
    Boolean(input.overrideLine?.trim());

  lines.push(needsAttention ? "Needs you." : "Nothing needs you.");
  return { body: lines.join("\n"), needsAttention };
}

export function composeMissedMorningReport(weekday: string): {
  body: string;
  needsAttention: true;
} {
  return {
    body: `${weekday} morning\nThe morning check did not run.\nNeeds you.`,
    needsAttention: true,
  };
}

const CODE_LINE =
  /^Code tests (?:passed|failed|were not reported)(?:: .+)?(?: \([^)]+\))?\.$/;
const SITE_LINE =
  /^(?:The site answered from outside|The site did not answer from outside|The outside site check was not reported)(?: \([^)]+\))?\.$/;

export type OutsideCheckCutoff = { hour: number; minute: number };

/**
 * Local time after which a still-missing outside check sets Needs you.
 * Unset or unusable values use 16:00.
 */
export function readOutsideCheckCutoff(
  env: NodeJS.ProcessEnv = process.env,
): OutsideCheckCutoff {
  const raw = env[OUTSIDE_CHECK_CUTOFF_ENV]?.trim() || OUTSIDE_CHECK_CUTOFF_DEFAULT;
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) {
    return { hour: 16, minute: 0 };
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    return { hour: 16, minute: 0 };
  }
  return { hour, minute };
}

/** True until the cutoff minute in the morning-note time zone. The cutoff minute itself is not before. */
export function isBeforeOutsideCheckCutoff(
  now: Date,
  cutoff: OutsideCheckCutoff = readOutsideCheckCutoff(),
  timeZone = readBusinessTimeZone(),
): boolean {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const minute = Number(parts.find((part) => part.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return false;
  }
  return hour < cutoff.hour || (hour === cutoff.hour && minute < cutoff.minute);
}

export function outsideCheckWhenLabel(reportDate: string, priorDate: string): string {
  if (priorDate === previousMorningReportDate(reportDate)) {
    return "yesterday";
  }
  return priorDate;
}

export function datedOutsideCheckLine(line: string, when: string): string {
  if (!when || !line.endsWith(".")) {
    return line;
  }
  return `${line.slice(0, -1)} (${when}).`;
}

const DISCORD_MISSING_LINE = "Discord was not sent. The morning webhook is not set.";

export function outsideChecksAreReported(
  codeTests: MorningCheckState,
  siteCheck: MorningCheckState,
): boolean {
  return codeTests !== "not_reported" && siteCheck !== "not_reported";
}

/** Fill in a note that was written before the outside result arrived. */
export function applyOutsideResultToMorningNote(
  body: string,
  input: {
    codeTests: MorningCheckState;
    siteCheck: MorningCheckState;
    discordConfigured: boolean;
    codeTestsDetail?: string;
    overrideLine?: string;
  },
): { body: string; needsAttention: boolean } {
  const lines = body
    .split("\n")
    .filter(
      (line) =>
        line !== DISCORD_MISSING_LINE &&
        line !== "Discord did not accept the note." &&
        !/^The outside check was still missing after \d{2}:\d{2}\.$/.test(line) &&
        !/^(?:Nothing needs you|Needs you)\.$/.test(line) &&
        !line.startsWith("Override check:"),
    );
  let replacedCode = false;
  let replacedSite = false;
  const next = lines.map((line) => {
    if (!replacedCode && CODE_LINE.test(line)) {
      replacedCode = true;
      return codeLine(input.codeTests, input.codeTestsDetail);
    }
    if (!replacedSite && SITE_LINE.test(line)) {
      replacedSite = true;
      return siteLine(input.siteCheck);
    }
    return line;
  });
  if (!replacedCode) {
    next.splice(
      Math.min(1, next.length),
      0,
      codeLine(input.codeTests, input.codeTestsDetail),
    );
  }
  if (input.overrideLine?.trim()) {
    const siteIndex = next.findIndex((line) => SITE_LINE.test(line));
    next.splice(siteIndex + 1, 0, input.overrideLine.trim());
  }
  if (!replacedSite) {
    const codeIndex = next.findIndex((line) => CODE_LINE.test(line));
    next.splice(codeIndex + 1, 0, siteLine(input.siteCheck));
  }
  if (!input.discordConfigured) {
    next.push(DISCORD_MISSING_LINE);
  }
  const needsAttention =
    input.codeTests !== "passed" ||
    input.siteCheck !== "passed" ||
    !input.discordConfigured ||
    Boolean(input.overrideLine?.trim()) ||
    next.some((line) => otherMorningLineNeedsAttention(line));
  next.push(needsAttention ? "Needs you." : "Nothing needs you.");
  return { body: next.join("\n"), needsAttention };
}

export function outsideCheckStillMissingLine(cutoff: OutsideCheckCutoff): string {
  const hour = String(cutoff.hour).padStart(2, "0");
  const minute = String(cutoff.minute).padStart(2, "0");
  return `The outside check was still missing after ${hour}:${minute}.`;
}

/**
 * After the cutoff, a still-missing outside result rewrites today's note and
 * asks for one Discord alert. An arrived result, a time before the cutoff,
 * or a note that already has the missing line does nothing.
 */
export function planOutsideCheckFollowUp(input: {
  now: Date;
  cutoff?: OutsideCheckCutoff;
  external: {
    codeTests: MorningCheckState;
    siteCheck: MorningCheckState;
    detail?: string;
  } | null;
  noteBody: string | null;
  discordConfigured: boolean;
}):
  | { action: "none"; reason: "before-cutoff" | "arrived" | "already-sent" }
  | { action: "alert"; body: string; needsAttention: true } {
  const cutoff = input.cutoff ?? readOutsideCheckCutoff();
  if (isBeforeOutsideCheckCutoff(input.now, cutoff)) {
    return { action: "none", reason: "before-cutoff" };
  }
  const codeTests = input.external?.codeTests ?? "not_reported";
  const siteCheck = input.external?.siteCheck ?? "not_reported";
  if (outsideChecksAreReported(codeTests, siteCheck)) {
    return { action: "none", reason: "arrived" };
  }
  const marker = outsideCheckStillMissingLine(cutoff);
  if (input.noteBody?.includes(marker)) {
    return { action: "none", reason: "already-sent" };
  }
  const followDetail = parseExternalCheckDetail(input.external?.detail);
  const rewritten = applyOutsideResultToMorningNote(input.noteBody ?? "Morning note", {
    codeTests,
    siteCheck,
    discordConfigured: input.discordConfigured,
    codeTestsDetail: followDetail.codeTestsDetail,
    overrideLine: followDetail.overrideLine,
  });
  const withMarker = appendMorningIssue(rewritten, marker);
  return { action: "alert", body: withMarker.body, needsAttention: true };
}

function otherMorningLineNeedsAttention(line: string): boolean {
  return (
    line === "Last night did not finish." ||
    line === "Prices are not from the last day." ||
    CHAIN_PRICE_REPEAT_LINE.test(line) ||
    line === "No new areas were added." ||
    line === "No nearby areas are left to add." ||
    line === "No surrounding areas are left to add." ||
    line === "Cloudflare was not checked." ||
    line === "The tunnel was not connected." ||
    line === "The tunnel was not fully connected." ||
    line === CLOUDFLARE_MORE_THAN_USUAL_LINE ||
    line.startsWith("Override check:") ||
    line.startsWith("Could not add ") ||
    line.includes("could not be listed") ||
    line.endsWith("has no sale source.") ||
    RECIPE_IMPORT_STREAK_LINE.test(line) ||
    line === COVERAGE_DROP_AGAIN_LINE ||
    ROWS_FELL_LINE.test(line) ||
    MATCHED_FELL_LINE.test(line) ||
    THIN_PAGE_AGAIN_LINE.test(line) ||
    (line.includes("did not answer") && !SITE_LINE.test(line))
  );
}

export function appendMorningIssue(
  note: { body: string; needsAttention: boolean },
  line: string,
): { body: string; needsAttention: true } {
  const withoutClose = note.body.replace(/\n(?:Nothing needs you|Needs you)\.$/, "");
  return {
    body: `${withoutClose}\n${line}\nNeeds you.`,
    needsAttention: true,
  };
}

export function codeLine(
  state: MorningCheckState,
  detail?: string,
): string {
  const trimmed = detail?.trim().replace(/\.+$/, "") ?? "";
  if (state === "passed") {
    return "Code tests passed.";
  }
  if (state === "failed") {
    return trimmed ? `Code tests failed: ${trimmed}.` : "Code tests failed.";
  }
  return "Code tests were not reported.";
}

export function parseExternalCheckDetail(detail: string | undefined): {
  codeTestsDetail: string;
  overrideLine: string;
} {
  const raw = detail?.trim() ?? "";
  if (!raw) {
    return { codeTestsDetail: "", overrideLine: "" };
  }
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as {
        code?: unknown;
        overrides?: unknown;
      };
      return {
        codeTestsDetail: typeof parsed.code === "string" ? parsed.code : "",
        overrideLine:
          typeof parsed.overrides === "string" ? parsed.overrides : "",
      };
    } catch {
      return { codeTestsDetail: raw, overrideLine: "" };
    }
  }
  return { codeTestsDetail: raw, overrideLine: "" };
}

export function formatExternalCheckDetail(input: {
  codeTestsDetail?: string;
  overrideLine?: string;
}): string {
  const code = input.codeTestsDetail?.trim() ?? "";
  const overrides = input.overrideLine?.trim() ?? "";
  if (!code && !overrides) {
    return "";
  }
  return JSON.stringify({
    ...(code ? { code } : {}),
    ...(overrides ? { overrides } : {}),
  }).slice(0, 500);
}

function siteLine(state: MorningCheckState): string {
  if (state === "passed") {
    return "The site answered from outside.";
  }
  if (state === "failed") {
    return "The site did not answer from outside.";
  }
  return "The outside site check was not reported.";
}

function summarizeZipResults(
  results: readonly { zipCode: string; outcome: ZipProbeOutcome }[],
): string | null {
  if (results.length === 0) {
    return null;
  }
  if (results.every((row) => row.outcome === "waiting")) {
    return "New areas are waiting for a finished night.";
  }
  const checked = results.filter((row) => row.outcome !== "waiting");
  if (checked.length === 0) {
    return null;
  }
  const failed = checked.filter((row) => row.outcome === "failed").length;
  const dinners = checked.filter((row) => row.outcome === "dinners").length;
  const mapOnly = checked.filter((row) => row.outcome === "map-only").length;
  const noStores = checked.filter((row) => row.outcome === "no-stores").length;
  const answered = checked.length - failed;
  const parts = [
    `Checked ${checked.length} ${checked.length === 1 ? "area" : "areas"}.`,
  ];
  if (failed === 0) {
    parts.push(
      answered === 1 ? "It answered." : `All ${answered} answered.`,
    );
  } else {
    parts.push(
      `${failed} ${failed === 1 ? "area did" : "areas did"} not answer.`,
    );
  }
  if (mapOnly > 0) {
    parts.push(
      mapOnly === 1 ? "1 is on the map only." : `${mapOnly} are on the map only.`,
    );
  }
  if (dinners > 0) {
    parts.push(
      dinners === 1 ? "1 showed dinners." : `${dinners} showed dinners.`,
    );
  }
  if (noStores > 0) {
    parts.push(
      noStores === 1
        ? "1 answered with no stores yet."
        : `${noStores} answered with no stores yet.`,
    );
  }
  return parts.join(" ");
}

export function isDiscordWebhookUrl(value: string | undefined): boolean {
  const url = value?.trim();
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === "https:" &&
      (parsed.hostname === "discord.com" ||
        parsed.hostname === "discordapp.com") &&
      parsed.pathname.startsWith("/api/webhooks/")
    );
  } catch {
    return false;
  }
}
