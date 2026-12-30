import { formatBusinessCalendarDate, formatBusinessWeekday } from "@/lib/business-time-zone";

export const SAME_AD_MATCHES = ["same", "different", "missing", "unconfirmed"] as const;
export type SameAdMatch = (typeof SAME_AD_MATCHES)[number];

export const AD_CHANGEOVER_WEEKDAY_ENV = "YUM4LESS_AD_CHANGEOVER_WEEKDAY";
export const DEFAULT_AD_CHANGEOVER_WEEKDAY = "Wednesday";

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export type FlyerIdentity = {
  flyerId: string;
  validFrom: string | null;
  validThrough: string | null;
};

export type PricedItem = {
  name: string;
  price: number;
};

export function readChangeoverWeekday(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env[AD_CHANGEOVER_WEEKDAY_ENV]?.trim() || DEFAULT_AD_CHANGEOVER_WEEKDAY;
  const match = WEEKDAYS.find((day) => day.toLowerCase() === raw.toLowerCase());
  if (!match) {
    throw new Error(
      `${AD_CHANGEOVER_WEEKDAY_ENV} must be an English weekday (got ${raw}).`,
    );
  }
  return match;
}

export function isChangeoverNight(
  now: Date,
  timeZone: string,
  changeoverWeekday = DEFAULT_AD_CHANGEOVER_WEEKDAY,
): boolean {
  return formatBusinessWeekday(now, timeZone) === changeoverWeekday;
}

/** The changeover date for the ad week that contains `now`, walking back at most six days. */
export function currentAdWeek(
  now: Date,
  timeZone: string,
  changeoverWeekday = DEFAULT_AD_CHANGEOVER_WEEKDAY,
): string {
  for (let back = 0; back < 7; back += 1) {
    const day = new Date(now.getTime() - back * 24 * 60 * 60 * 1000);
    if (formatBusinessWeekday(day, timeZone) === changeoverWeekday) {
      return formatBusinessCalendarDate(day, timeZone);
    }
  }
  return formatBusinessCalendarDate(now, timeZone);
}

/** Proposed default. A real run reads `same_ad_settings.overlap_same_percent` (migration 051). */
export const DEFAULT_SAME_AD_OVERLAP_PERCENT = 90;

export const PAGE_DID_NOT_FULLY_LOAD = "page did not fully load";
export const SKIPPED_THIS_WEEK = "Skipped this week.";
export const ANCHOR_PAGE_DID_NOT_FULLY_LOAD = "Anchor page did not fully load.";

export function dateOnly(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value.trim());
  return match?.[1] ?? null;
}

export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map((part) => Number(part));
  if (!year || !month || !day) {
    return isoDate;
  }
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  return utc.toISOString().slice(0, 10);
}

/**
 * The flyer whose dates cover this ad week.
 * A flyer that starts after the week ends is ignored, even when the list also contains it.
 */
export function flyerCoveringAdWeek(
  flyers: readonly FlyerIdentity[],
  adWeek: string,
): FlyerIdentity | null {
  const weekStart = dateOnly(adWeek);
  if (!weekStart) {
    return null;
  }
  const weekEnd = addCalendarDays(weekStart, 6);
  const covering = flyers.filter((flyer) => {
    const from = dateOnly(flyer.validFrom);
    const through = dateOnly(flyer.validThrough);
    if (!from || !through) {
      return false;
    }
    if (from > weekEnd) {
      return false;
    }
    if (through < weekStart) {
      return false;
    }
    return true;
  });
  covering.sort((left, right) => {
    const fromDiff = (dateOnly(right.validFrom) ?? "").localeCompare(dateOnly(left.validFrom) ?? "");
    if (fromDiff !== 0) {
      return fromDiff;
    }
    return left.flyerId.localeCompare(right.flyerId);
  });
  const chosen = covering[0];
  if (!chosen) {
    return null;
  }
  return {
    flyerId: chosen.flyerId,
    validFrom: dateOnly(chosen.validFrom),
    validThrough: dateOnly(chosen.validThrough),
  };
}

export function singleFlyerKey(flyer: FlyerIdentity): string {
  return `${flyer.flyerId}|${flyer.validFrom ?? ""}|${flyer.validThrough ?? ""}`;
}

export function differentIdSameContentDetail(percent: number): string {
  return `different flyer id, same content (${percent}%)`;
}

export function overlapDetail(percent: number): string {
  return `${percent}% overlap`;
}

export function contentGroupKey(canonicalId: string): string {
  return `content:${canonicalId}`;
}

/** A section that hit max-wait, or that returned no cards, did not finish loading. */
export function pageDidNotFullyLoad(
  sections: readonly { stop: string; cards: number }[] | null | undefined,
): boolean {
  if (!sections || sections.length === 0) {
    return false;
  }
  return sections.some((section) => section.stop === "max-wait" || section.cards === 0);
}

export function retailerStoreNumber(sourceStoreId: string | null | undefined): string | null {
  const raw = sourceStoreId?.trim() ?? "";
  if (/^\d+$/.test(raw)) {
    return raw.replace(/^0+/, "") || raw;
  }
  const prefixed = /^(?:publix|target)-(\d+)$/i.exec(raw);
  const digits = prefixed?.[1]?.replace(/^0+/, "");
  return digits ? digits : null;
}

export function matchStoreByNumber<T extends { sourceStoreId: string | null }>(
  stores: readonly T[],
  storeNumber: string | null,
): T | null {
  const wanted = retailerStoreNumber(storeNumber);
  if (!wanted) {
    return null;
  }
  return stores.find((store) => retailerStoreNumber(store.sourceStoreId) === wanted) ?? null;
}

export type SameAdRotationHint = {
  /** Partial or otherwise unconfirmed pages from the last run. These go first. */
  retryFirstIds?: ReadonlySet<string>;
  /** Last ad week on which the store was fully checked. Missing means never. */
  lastFullCheckWeek?: ReadonlyMap<string, string>;
  /** Stores fully checked inside the current N-changeover window. */
  fullyCheckedInWindowIds?: ReadonlySet<string>;
};

/** N = ceil(in-scope stores / per-run cap). The cap comes from same_ad_settings. */
export function rotationChangeoverCount(storeCount: number, samplePerRun: number): number {
  if (storeCount <= 0) {
    return 1;
  }
  return Math.max(1, Math.ceil(storeCount / Math.max(1, samplePerRun)));
}

/**
 * A skipped, timed-out, or partial page is not a completed check.
 * A store whose own page loaded still counts when only the anchor page was partial.
 */
export function storeWasFullyChecked(match: string, detail: string | null | undefined): boolean {
  if (detail === PAGE_DID_NOT_FULLY_LOAD) {
    return false;
  }
  if (detail === ANCHOR_PAGE_DID_NOT_FULLY_LOAD) {
    return true;
  }
  return match === "same" || match === "different" || match === "missing";
}

/**
 * Pick the next sample.
 * Partial pages from the last run go first. Then stores that have waited longest
 * without a full check. A store id sort is only the tie-break.
 * `mustIncludeId` is kept for callers that still pass an anchor; coverage order wins
 * when a rotation hint is present.
 */
export function rotateStoresForSample<T extends { id: string }>(
  stores: readonly T[],
  limit: number,
  priorCheckedIds: ReadonlySet<string>,
  mustIncludeId: string | null,
  rotation?: SameAdRotationHint,
): { picked: T[]; skipped: T[] } {
  const cap = Math.max(0, limit);
  const retryFirst = rotation?.retryFirstIds ?? new Set<string>();
  const fullyChecked = rotation?.fullyCheckedInWindowIds ?? priorCheckedIds;
  const lastWeek = rotation?.lastFullCheckWeek ?? new Map<string, string>();
  const ordered = [...stores].sort((left, right) => {
    const leftRank = rotationRank(left.id, retryFirst, fullyChecked, lastWeek);
    const rightRank = rotationRank(right.id, retryFirst, fullyChecked, lastWeek);
    if (leftRank.bucket !== rightRank.bucket) {
      return leftRank.bucket - rightRank.bucket;
    }
    if (leftRank.week !== rightRank.week) {
      return leftRank.week.localeCompare(rightRank.week);
    }
    return left.id.localeCompare(right.id);
  });
  const picked: T[] = [];
  const must =
    !rotation && mustIncludeId
      ? ordered.find((store) => store.id === mustIncludeId)
      : undefined;
  if (must && cap > 0) {
    picked.push(must);
  }
  for (const store of ordered) {
    if (picked.length >= cap) {
      break;
    }
    if (picked.some((entry) => entry.id === store.id)) {
      continue;
    }
    picked.push(store);
  }
  const pickedIds = new Set(picked.map((store) => store.id));
  return {
    picked,
    skipped: [...stores]
      .sort((left, right) => left.id.localeCompare(right.id))
      .filter((store) => !pickedIds.has(store.id)),
  };
}

function rotationRank(
  storeId: string,
  retryFirst: ReadonlySet<string>,
  fullyChecked: ReadonlySet<string>,
  lastWeek: ReadonlyMap<string, string>,
): { bucket: number; week: string } {
  if (retryFirst.has(storeId)) {
    return { bucket: 0, week: lastWeek.get(storeId) ?? "" };
  }
  if (!fullyChecked.has(storeId)) {
    return { bucket: 1, week: lastWeek.get(storeId) ?? "" };
  }
  return { bucket: 2, week: lastWeek.get(storeId) ?? "" };
}

export type FlyerWeekRow = {
  zipCode: string;
  flyer: FlyerIdentity | null;
  match: SameAdMatch;
  groupKey: string | null;
  flyerKey: string | null;
  overlapPercent: number | null;
  detail: string | null;
};

/**
 * Same flyer id as the anchor is the same ad.
 * A different id is the same ad when item overlap reaches the threshold, and a different ad below it.
 * ZIPs that share that content use one group key.
 */
export function compareFlyersForAdWeek(input: {
  adWeek: string;
  anchorZip: string;
  zipCodes: readonly string[];
  flyersByZip: ReadonlyMap<string, readonly FlyerIdentity[]>;
  itemsByFlyerId: ReadonlyMap<string, readonly PricedItem[]>;
  failedFlyerIds?: ReadonlySet<string>;
  overlapSamePercent: number;
}): { rows: FlyerWeekRow[]; contentMerges: number } {
  const chosen = new Map<string, FlyerIdentity | null>();
  for (const zipCode of input.zipCodes) {
    chosen.set(zipCode, flyerCoveringAdWeek(input.flyersByZip.get(zipCode) ?? [], input.adWeek));
  }
  const anchorFlyer = chosen.get(input.anchorZip) ?? null;
  const ids = [...new Set([...chosen.values()].filter((flyer): flyer is FlyerIdentity => Boolean(flyer)).map((flyer) => flyer.flyerId))];
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const current = parent.get(id) ?? id;
    if (current === id) {
      return id;
    }
    const root = find(current);
    parent.set(id, root);
    return root;
  };
  const union = (left: string, right: string) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot === rightRoot) {
      return;
    }
    if (leftRoot < rightRoot) {
      parent.set(rightRoot, leftRoot);
      return;
    }
    parent.set(leftRoot, rightRoot);
  };
  const failed = input.failedFlyerIds ?? new Set<string>();
  for (let leftIndex = 0; leftIndex < ids.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < ids.length; rightIndex += 1) {
      const leftId = ids[leftIndex]!;
      const rightId = ids[rightIndex]!;
      if (failed.has(leftId) || failed.has(rightId)) {
        continue;
      }
      const overlap = promotionOverlapPercent(
        input.itemsByFlyerId.get(leftId) ?? [],
        input.itemsByFlyerId.get(rightId) ?? [],
      );
      if (overlap !== null && overlap >= input.overlapSamePercent) {
        union(leftId, rightId);
      }
    }
  }
  const members = new Map<string, string[]>();
  for (const id of ids) {
    const root = find(id);
    const list = members.get(root) ?? [];
    list.push(id);
    members.set(root, list);
  }
  const canonicalOf = new Map<string, string>();
  let contentMerges = 0;
  for (const list of members.values()) {
    const sorted = [...list].sort((left, right) => left.localeCompare(right));
    const canonical =
      anchorFlyer && sorted.includes(anchorFlyer.flyerId) ? anchorFlyer.flyerId : sorted[0]!;
    if (sorted.length > 1) {
      contentMerges += sorted.length - 1;
    }
    for (const id of sorted) {
      canonicalOf.set(id, canonical);
    }
  }

  const rows: FlyerWeekRow[] = [];
  for (const zipCode of input.zipCodes) {
    const flyer = chosen.get(zipCode) ?? null;
    if (!flyer) {
      rows.push({
        zipCode,
        flyer: null,
        match: "missing",
        groupKey: null,
        flyerKey: null,
        overlapPercent: null,
        detail: null,
      });
      continue;
    }
    const flyerKey = singleFlyerKey(flyer);
    const groupKey = contentGroupKey(canonicalOf.get(flyer.flyerId) ?? flyer.flyerId);
    if (!anchorFlyer) {
      rows.push({
        zipCode,
        flyer,
        match: "different",
        groupKey,
        flyerKey,
        overlapPercent: null,
        detail: null,
      });
      continue;
    }
    if (flyer.flyerId === anchorFlyer.flyerId) {
      rows.push({
        zipCode,
        flyer,
        match: "same",
        groupKey,
        flyerKey,
        overlapPercent: null,
        detail: null,
      });
      continue;
    }
    if (failed.has(flyer.flyerId) || failed.has(anchorFlyer.flyerId)) {
      rows.push({
        zipCode,
        flyer,
        match: "unconfirmed",
        groupKey: null,
        flyerKey,
        overlapPercent: null,
        detail: "Flyer items could not be read.",
      });
      continue;
    }
    const overlap = promotionOverlapPercent(
      input.itemsByFlyerId.get(anchorFlyer.flyerId) ?? [],
      input.itemsByFlyerId.get(flyer.flyerId) ?? [],
    );
    if (overlap === null) {
      rows.push({
        zipCode,
        flyer,
        match: "unconfirmed",
        groupKey: null,
        flyerKey,
        overlapPercent: null,
        detail: "Flyer items could not be read.",
      });
      continue;
    }
    if (overlap >= input.overlapSamePercent) {
      rows.push({
        zipCode,
        flyer,
        match: "same",
        groupKey,
        flyerKey,
        overlapPercent: overlap,
        detail: differentIdSameContentDetail(overlap),
      });
      continue;
    }
    rows.push({
      zipCode,
      flyer,
      match: "different",
      groupKey,
      flyerKey,
      overlapPercent: overlap,
      detail: overlapDetail(overlap),
    });
  }
  return { rows, contentMerges };
}

/** Group ids whose priced items overlap at or above the threshold. The preferred id stays the group name when it is a member. */
export function canonicalIdsByOverlap(input: {
  ids: readonly string[];
  itemsById: ReadonlyMap<string, readonly PricedItem[]>;
  overlapSamePercent: number;
  preferredId: string | null;
}): Map<string, string> {
  const ids = [...new Set(input.ids)];
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const current = parent.get(id) ?? id;
    if (current === id) {
      return id;
    }
    const root = find(current);
    parent.set(id, root);
    return root;
  };
  const union = (left: string, right: string) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot === rightRoot) {
      return;
    }
    if (leftRoot < rightRoot) {
      parent.set(rightRoot, leftRoot);
      return;
    }
    parent.set(leftRoot, rightRoot);
  };
  for (let leftIndex = 0; leftIndex < ids.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < ids.length; rightIndex += 1) {
      const overlap = promotionOverlapPercent(
        input.itemsById.get(ids[leftIndex]!) ?? [],
        input.itemsById.get(ids[rightIndex]!) ?? [],
      );
      if (overlap !== null && overlap >= input.overlapSamePercent) {
        union(ids[leftIndex]!, ids[rightIndex]!);
      }
    }
  }
  const members = new Map<string, string[]>();
  for (const id of ids) {
    const root = find(id);
    const list = members.get(root) ?? [];
    list.push(id);
    members.set(root, list);
  }
  const canonicalOf = new Map<string, string>();
  for (const list of members.values()) {
    const sorted = [...list].sort((left, right) => left.localeCompare(right));
    const canonical =
      input.preferredId && sorted.includes(input.preferredId) ? input.preferredId : sorted[0]!;
    for (const id of sorted) {
      canonicalOf.set(id, canonical);
    }
  }
  return canonicalOf;
}

/** Connected active ZIPs. Touching outlines are a candidate hint, not the ad group. */
export function zipGroupsFromTouching(
  zipCodes: readonly string[],
  touchingByZip: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const active = new Set(zipCodes);
  const parent = new Map<string, string>(zipCodes.map((zipCode) => [zipCode, zipCode]));

  const find = (zipCode: string): string => {
    const current = parent.get(zipCode) ?? zipCode;
    if (current === zipCode) {
      return zipCode;
    }
    const root = find(current);
    parent.set(zipCode, root);
    return root;
  };

  const union = (left: string, right: string) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) {
      parent.set(rightRoot, leftRoot);
    }
  };

  for (const zipCode of zipCodes) {
    for (const neighbor of touchingByZip.get(zipCode) ?? []) {
      if (active.has(neighbor)) {
        union(zipCode, neighbor);
      }
    }
  }

  const groups = new Map<string, string[]>();
  for (const zipCode of zipCodes) {
    const root = find(zipCode);
    const group = groups.get(root) ?? [];
    group.push(zipCode);
    groups.set(root, group);
  }
  return [...groups.values()].map((group) => [...group].sort());
}

/**
 * Share of item names, across both stores, that appear in both at the same price.
 * An empty list cannot be compared.
 */
export function promotionOverlapPercent(
  left: readonly PricedItem[],
  right: readonly PricedItem[],
): number | null {
  const leftPrices = lowestPriceByName(left);
  const rightPrices = lowestPriceByName(right);
  if (leftPrices.size === 0 || rightPrices.size === 0) {
    return null;
  }
  const names = new Set([...leftPrices.keys(), ...rightPrices.keys()]);
  let matched = 0;
  for (const name of names) {
    const leftPrice = leftPrices.get(name);
    const rightPrice = rightPrices.get(name);
    if (leftPrice !== undefined && rightPrice !== undefined && leftPrice === rightPrice) {
      matched += 1;
    }
  }
  return Math.round((matched / names.size) * 100);
}

function lowestPriceByName(items: readonly PricedItem[]): Map<string, number> {
  const prices = new Map<string, number>();
  for (const item of items) {
    const name = item.name.trim().toLowerCase();
    if (!name || !Number.isFinite(item.price)) {
      continue;
    }
    const current = prices.get(name);
    if (current === undefined || item.price < current) {
      prices.set(name, item.price);
    }
  }
  return prices;
}

export type SameAdStateCount = {
  state: string;
  count: number;
};

export type SameAdMorningClause = {
  displayName: string;
  mode: "flipp_regional" | "store_page" | "store_promotions";
  sameCount: number;
  differentCount: number;
  missingCount: number;
  unconfirmedCount: number;
  groupCount: number;
  groupsByState: readonly SameAdStateCount[];
  contentMerges: number;
  skippedStoreIds: readonly string[];
  rotationChecked?: number;
  rotationTotal?: number;
  rotationChangeovers?: number;
  rotationOverdue?: boolean;
  rotationStarting?: boolean;
};

export function sameAdMorningLine(input: {
  clauses: readonly SameAdMorningClause[];
  stoppedStatus: number | null;
}): string | null {
  if (input.clauses.length === 0 && input.stoppedStatus === null) {
    return null;
  }
  const parts = input.clauses.map((clause) => formatSameAdChainLine(clause));
  const stopped =
    input.stoppedStatus === null ? "" : ` Stopped after HTTP ${input.stoppedStatus}.`;
  if (parts.length === 0) {
    return `Same-ad check:${stopped}`.trim();
  }
  return `Same-ad check: ${parts.join("; ")}.${stopped}`;
}

export function formatSameAdChainLine(clause: SameAdMorningClause): string {
  const groups = clause.groupCount === 1 ? "ad group" : "ad groups";
  const stateBits = clause.groupsByState
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.count} ${entry.state}`)
    .join(", ");
  const groupPart = stateBits
    ? `${clause.groupCount} ${groups} (${stateBits})`
    : `${clause.groupCount} ${groups}`;
  const counts = `same ${clause.sameCount}, different ${clause.differentCount}, missing ${clause.missingCount}, unconfirmed ${clause.unconfirmedCount}`;
  const merges = `${clause.contentMerges} different id, same content`;
  const skipped =
    clause.skippedStoreIds.length === 0
      ? ""
      : `; skipped ${clause.skippedStoreIds.join(", ")}`;
  const rotation =
    clause.rotationTotal === undefined || clause.rotationChangeovers === undefined
      ? ""
      : `; rotation: ${clause.rotationChecked ?? 0} of ${clause.rotationTotal} stores checked in the last ${clause.rotationChangeovers} changeovers${
          clause.rotationStarting
            ? "; rotation starting"
            : clause.rotationOverdue
              ? "; rotation overdue"
              : ""
        }`;
  return `${clause.displayName}: ${groupPart}; ${counts}; ${merges}${skipped}${rotation}`;
}

/** One state per content group: the state that covers the most of its ZIPs. */
export function countAdGroupsByState(input: {
  zipsByGroup: ReadonlyMap<string, readonly string[]>;
  zipState: ReadonlyMap<string, string>;
}): SameAdStateCount[] {
  const counts = new Map<string, number>();
  for (const zipCodes of input.zipsByGroup.values()) {
    const tally = new Map<string, number>();
    for (const zipCode of zipCodes) {
      const state = input.zipState.get(zipCode)?.trim();
      if (!state) {
        continue;
      }
      tally.set(state, (tally.get(state) ?? 0) + 1);
    }
    if (tally.size === 0) {
      continue;
    }
    const top = [...tally.entries()].sort(
      (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
    )[0]!;
    counts.set(top[0], (counts.get(top[0]) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([state, count]) => ({ state, count }));
}

export function flippNoFlyerLine(displayName: string): string {
  return `${displayName}: Flipp listed no flyer for any active ZIP last night`;
}

export function parkedFlyerLine(input: {
  displayName: string;
  shopperRanked: boolean;
  hasFlyer: boolean;
  flippLookup?: boolean;
}): string | null {
  if (!input.shopperRanked && input.hasFlyer) {
    return `${input.displayName}: a flyer is listed for at least one active ZIP.`;
  }
  if (input.shopperRanked && !input.hasFlyer && input.flippLookup) {
    return flippNoFlyerLine(input.displayName);
  }
  return null;
}
