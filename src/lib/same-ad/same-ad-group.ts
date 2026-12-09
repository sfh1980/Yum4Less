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

export function flyerIdentityKey(flyers: readonly FlyerIdentity[]): string {
  if (flyers.length === 0) {
    return "missing";
  }
  return [...flyers]
    .map(
      (flyer) =>
        `${flyer.flyerId}|${flyer.validFrom ?? ""}|${flyer.validThrough ?? ""}`,
    )
    .sort()
    .join(",");
}

export function matchFlyersAgainstAnchor(
  anchor: readonly FlyerIdentity[],
  current: readonly FlyerIdentity[],
): Exclude<SameAdMatch, "unconfirmed"> {
  const anchorKey = flyerIdentityKey(anchor);
  const currentKey = flyerIdentityKey(current);
  if (currentKey === "missing") {
    return "missing";
  }
  if (anchorKey === "missing") {
    return "different";
  }
  return anchorKey === currentKey ? "same" : "different";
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

export function sampleStoresPerGroup<T extends { id: string; zipCode: string }>(
  groups: readonly (readonly string[])[],
  stores: readonly T[],
  limit: number,
): T[] {
  const cap = Math.max(0, limit);
  const picked: T[] = [];
  for (const group of groups) {
    const members = new Set(group);
    const inGroup = stores
      .filter((store) => members.has(store.zipCode))
      .sort((left, right) => left.id.localeCompare(right.id));
    picked.push(...inGroup.slice(0, cap));
  }
  return picked;
}

export function referenceStoreId<T extends { id: string; zipCode: string }>(
  stores: readonly T[],
  anchorZip: string,
): string | null {
  if (stores.length === 0) {
    return null;
  }
  const inAnchor = stores
    .filter((store) => store.zipCode === anchorZip)
    .sort((left, right) => left.id.localeCompare(right.id));
  if (inAnchor[0]) {
    return inAnchor[0].id;
  }
  return [...stores].sort((left, right) => left.id.localeCompare(right.id))[0]!.id;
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

export type SameAdMorningClause = {
  displayName: string;
  mode: "flipp_regional" | "store_page" | "store_promotions";
  sameCount: number;
  checkedCount: number;
  groupCount: number;
  overlapPercent: number | null;
  comparedStores: number;
};

export function sameAdMorningLine(input: {
  clauses: readonly SameAdMorningClause[];
  stoppedStatus: number | null;
}): string | null {
  if (input.clauses.length === 0 && input.stoppedStatus === null) {
    return null;
  }
  const parts = input.clauses.map((clause) => {
    if (clause.mode === "flipp_regional") {
      return `${clause.displayName} ${clause.sameCount}/${clause.checkedCount} ZIPs match`;
    }
    if (clause.mode === "store_page") {
      const groups = clause.groupCount === 1 ? "group" : "groups";
      return `${clause.displayName} ${clause.groupCount} ${groups}`;
    }
    if (clause.comparedStores < 2 || clause.overlapPercent === null) {
      return `${clause.displayName} stores were not compared`;
    }
    if (clause.overlapPercent === 100) {
      return `${clause.displayName} stores match (100% overlap)`;
    }
    return `${clause.displayName} stores differ (${clause.overlapPercent}% overlap)`;
  });
  const stopped =
    input.stoppedStatus === null ? "" : ` Stopped after HTTP ${input.stoppedStatus}.`;
  if (parts.length === 0) {
    return `Same-ad check:${stopped}`.trim();
  }
  return `Same-ad check: ${parts.join("; ")}.${stopped}`;
}

export function parkedFlyerLine(input: {
  displayName: string;
  shopperRanked: boolean;
  hasFlyer: boolean;
}): string | null {
  if (input.shopperRanked || !input.hasFlyer) {
    return null;
  }
  return `${input.displayName}: a flyer is listed for at least one active ZIP.`;
}
