import type { FlippFlyerSummary } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import { selectFlyersForWeeklyAdPersist } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import {
  flyerIdentityKey,
  matchFlyersAgainstAnchor,
  parkedFlyerLine,
  promotionOverlapPercent,
  referenceStoreId,
  sampleStoresPerGroup,
  sameAdMorningLine,
  zipGroupsFromTouching,
  type FlyerIdentity,
  type PricedItem,
  type SameAdMatch,
  type SameAdMorningClause,
} from "@/lib/same-ad/same-ad-group";
import { blockedStatus } from "@/lib/same-ad/same-ad-http";
import type { SameAdMode } from "@/lib/same-ad/same-ad-mode";

export type SameAdChain = {
  chainId: string;
  displayName: string;
  mode: SameAdMode;
  shopperRanked: boolean;
  flippMerchantName: string | null;
  weeklyAdAdapter: string | null;
};

export type SameAdStore = {
  id: string;
  chainId: string;
  zipCode: string;
  sourceStoreId: string | null;
};

export type StorePageAd =
  | { kind: "ad"; identity: string; validFrom: string | null; validThrough: string | null }
  | { kind: "missing" }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type StorePromotionAd =
  | { kind: "items"; items: PricedItem[] }
  | { kind: "missing" }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type FlyerListRead =
  | { kind: "flyers"; flyers: FlippFlyerSummary[] }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type SameAdFetchers = {
  listFlyers: (zipCode: string) => Promise<FlyerListRead>;
  readStorePage: (store: SameAdStore, chain: SameAdChain) => Promise<StorePageAd>;
  readStorePromotions: (store: SameAdStore, chain: SameAdChain) => Promise<StorePromotionAd>;
};

export type SameAdCheckRow = {
  chainId: string;
  displayName: string;
  mode: Exclude<SameAdMode, "none">;
  zipCode: string;
  storeId: string;
  match: SameAdMatch;
  groupKey: string | null;
  flyerKey: string | null;
  validFrom: string | null;
  validThrough: string | null;
  overlapPercent: number | null;
  detail: string | null;
  shopperRanked: boolean;
  hasFlyer: boolean;
};

export type SameAdRunResult = {
  adWeek: string;
  rows: SameAdCheckRow[];
  requestCount: number;
  durationMs: number;
  stoppedStatus: 403 | 429 | null;
  summary: string | null;
  parkedFlyerLines: string[];
};

const DEFAULT_SAMPLE = 3;

export async function runSameAdCheck(input: {
  adWeek: string;
  anchorZip: string;
  zipCodes: readonly string[];
  chains: readonly SameAdChain[];
  stores: readonly SameAdStore[];
  touchingByZip: ReadonlyMap<string, readonly string[]>;
  fetchers: SameAdFetchers;
  samplePerGroup?: number;
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SameAdRunResult> {
  const started = Date.now();
  const gapMs = input.gapMs ?? 0;
  const sleep = input.sleep ?? (async () => {});
  const samplePerGroup = input.samplePerGroup ?? DEFAULT_SAMPLE;
  let requestCount = 0;
  let stoppedStatus: 403 | 429 | null = null;
  const rows: SameAdCheckRow[] = [];

  const call = async <T>(read: () => Promise<T>): Promise<T | { kind: "stop"; status: 403 | 429 }> => {
    if (stoppedStatus !== null) {
      return { kind: "stop", status: stoppedStatus };
    }
    if (requestCount > 0 && gapMs > 0) {
      await sleep(gapMs);
    }
    requestCount += 1;
    try {
      const value = await read();
      if (isStopValue(value)) {
        stoppedStatus = value.status;
      }
      return value;
    } catch (error) {
      const status = blockedStatus(error);
      if (status) {
        stoppedStatus = status;
        return { kind: "stop", status };
      }
      throw error;
    }
  };

  const flyerLists = new Map<string, FlippFlyerSummary[] | "error">();
  const flippChains = input.chains.filter((chain) => chain.mode === "flipp_regional");
  if (flippChains.length > 0) {
    for (const zipCode of input.zipCodes) {
      if (stoppedStatus !== null) {
        break;
      }
      const listed = await call(() => input.fetchers.listFlyers(zipCode));
      if (isStopValue(listed)) {
        break;
      }
      if (listed.kind === "error") {
        flyerLists.set(zipCode, "error");
        continue;
      }
      flyerLists.set(zipCode, listed.flyers);
    }
    rows.push(
      ...flippRows({
        chains: flippChains,
        zipCodes: input.zipCodes,
        anchorZip: input.anchorZip,
        flyerLists,
        stopped: stoppedStatus !== null,
      }),
    );
  }

  if (stoppedStatus === null) {
    const groups = zipGroupsFromTouching(input.zipCodes, input.touchingByZip);
    for (const chain of input.chains) {
      if (chain.mode !== "store_page" || stoppedStatus !== null) {
        continue;
      }
      rows.push(
        ...(await storePageRows({
          chain,
          stores: input.stores.filter((store) => store.chainId === chain.chainId),
          groups,
          anchorZip: input.anchorZip,
          samplePerGroup,
          read: (store) => call(() => input.fetchers.readStorePage(store, chain)),
        })),
      );
    }
  }

  if (stoppedStatus === null) {
    for (const chain of input.chains) {
      if (chain.mode !== "store_promotions" || stoppedStatus !== null) {
        continue;
      }
      const admitted = input.stores.filter((store) => store.chainId === chain.chainId);
      const sampled = [...admitted]
        .sort((left, right) => left.id.localeCompare(right.id))
        .slice(0, samplePerGroup);
      rows.push(
        ...(await promotionRows({
          chain,
          admitted,
          sampled,
          read: (store) => call(() => input.fetchers.readStorePromotions(store, chain)),
        })),
      );
    }
  }

  const summary = sameAdMorningLine({
    clauses: morningClauses(rows),
    stoppedStatus,
  });
  const parkedFlyerLines = parkedLines(rows);

  return {
    adWeek: input.adWeek,
    rows,
    requestCount,
    durationMs: Date.now() - started,
    stoppedStatus,
    summary,
    parkedFlyerLines,
  };
}

function isStopValue(value: unknown): value is { kind: "stop"; status: 403 | 429 } {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    (value as { kind?: string }).kind === "stop" &&
    ((value as { status?: number }).status === 403 ||
      (value as { status?: number }).status === 429)
  );
}

function flyersForMerchant(
  flyers: readonly FlippFlyerSummary[],
  merchantName: string,
): FlyerIdentity[] {
  const matched = flyers.filter(
    (flyer) => flyer.merchant?.toLowerCase() === merchantName.toLowerCase(),
  );
  return selectFlyersForWeeklyAdPersist(matched)
    .map((flyer) => ({
      flyerId: String(flyer.id),
      validFrom: flyer.valid_from?.trim() || null,
      validThrough: flyer.valid_to?.trim() || null,
    }))
    .sort((left, right) => left.flyerId.localeCompare(right.flyerId));
}

function flippRows(input: {
  chains: readonly SameAdChain[];
  zipCodes: readonly string[];
  anchorZip: string;
  flyerLists: ReadonlyMap<string, FlippFlyerSummary[] | "error">;
  stopped: boolean;
}): SameAdCheckRow[] {
  const rows: SameAdCheckRow[] = [];
  for (const chain of input.chains) {
    const merchant = chain.flippMerchantName?.trim() ?? "";
    const anchorList = input.flyerLists.get(input.anchorZip);
    const anchorFlyers =
      !merchant || anchorList === undefined || anchorList === "error"
        ? []
        : flyersForMerchant(anchorList, merchant);
    for (const zipCode of input.zipCodes) {
      const listed = input.flyerLists.get(zipCode);
      if (!merchant) {
        rows.push(flippRow(chain, zipCode, "unconfirmed", null, "No Flipp merchant name on the chain."));
        continue;
      }
      if (listed === undefined) {
        rows.push(
          flippRow(
            chain,
            zipCode,
            "unconfirmed",
            null,
            input.stopped ? "Check stopped before this ZIP." : "Flyer list was not read.",
          ),
        );
        continue;
      }
      if (listed === "error") {
        rows.push(flippRow(chain, zipCode, "unconfirmed", null, "Flyer list failed."));
        continue;
      }
      const flyers = flyersForMerchant(listed, merchant);
      const anchorKnown = anchorList !== undefined && anchorList !== "error";
      const match = anchorKnown
        ? matchFlyersAgainstAnchor(anchorFlyers, flyers)
        : flyers.length === 0
          ? "missing"
          : "unconfirmed";
      const key = flyerIdentityKey(flyers);
      rows.push({
        ...flippRow(chain, zipCode, match, key === "missing" ? null : key, null),
        validFrom: flyers[0]?.validFrom ?? null,
        validThrough: flyers[0]?.validThrough ?? null,
        hasFlyer: flyers.length > 0,
      });
    }
  }
  return rows;
}

function flippRow(
  chain: SameAdChain,
  zipCode: string,
  match: SameAdMatch,
  flyerKey: string | null,
  detail: string | null,
): SameAdCheckRow {
  return {
    chainId: chain.chainId,
    displayName: chain.displayName,
    mode: "flipp_regional",
    zipCode,
    storeId: "",
    match,
    groupKey: flyerKey,
    flyerKey,
    validFrom: null,
    validThrough: null,
    overlapPercent: null,
    detail,
    shopperRanked: chain.shopperRanked,
    hasFlyer: false,
  };
}

async function storePageRows(input: {
  chain: SameAdChain;
  stores: readonly SameAdStore[];
  groups: readonly (readonly string[])[];
  anchorZip: string;
  samplePerGroup: number;
  read: (store: SameAdStore) => Promise<StorePageAd | { kind: "stop"; status: 403 | 429 }>;
}): Promise<SameAdCheckRow[]> {
  const sampled = sampleStoresPerGroup(input.groups, input.stores, input.samplePerGroup);
  const anchorId = referenceStoreId(sampled, input.anchorZip);
  const reads = new Map<string, Exclude<StorePageAd, { kind: "stop" }>>();
  for (const store of sampled) {
    const read = await input.read(store);
    if (read.kind === "stop") {
      break;
    }
    reads.set(store.id, read);
  }
  const anchorRead = anchorId ? reads.get(anchorId) : undefined;
  const anchorKey =
    anchorRead?.kind === "ad" ? anchorRead.identity : null;
  const rows: SameAdCheckRow[] = [];
  const sampledIds = new Set(sampled.map((store) => store.id));
  for (const store of input.stores) {
    if (!sampledIds.has(store.id)) {
      rows.push(
        pageRow(input.chain, store, "unconfirmed", null, null, "Not in this week's sample."),
      );
      continue;
    }
    const read = reads.get(store.id);
    if (!read) {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, "Check stopped before this store."));
      continue;
    }
    if (read.kind === "error") {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, read.message));
      continue;
    }
    if (read.kind === "missing") {
      rows.push(pageRow(input.chain, store, "missing", null, null, null));
      continue;
    }
    const match: SameAdMatch =
      store.id === anchorId
        ? "same"
        : anchorKey === null
          ? "unconfirmed"
          : read.identity === anchorKey
            ? "same"
            : "different";
    rows.push(
      pageRow(input.chain, store, match, read.identity, {
        validFrom: read.validFrom,
        validThrough: read.validThrough,
      }, null),
    );
  }
  return rows;
}

function pageRow(
  chain: SameAdChain,
  store: SameAdStore,
  match: SameAdMatch,
  groupKey: string | null,
  validity: { validFrom: string | null; validThrough: string | null } | null,
  detail: string | null,
): SameAdCheckRow {
  return {
    chainId: chain.chainId,
    displayName: chain.displayName,
    mode: "store_page",
    zipCode: store.zipCode,
    storeId: store.id,
    match,
    groupKey,
    flyerKey: groupKey,
    validFrom: validity?.validFrom ?? null,
    validThrough: validity?.validThrough ?? null,
    overlapPercent: null,
    detail,
    shopperRanked: chain.shopperRanked,
    hasFlyer: match === "same" || match === "different",
  };
}

async function promotionRows(input: {
  chain: SameAdChain;
  admitted: readonly SameAdStore[];
  sampled: readonly SameAdStore[];
  read: (store: SameAdStore) => Promise<StorePromotionAd | { kind: "stop"; status: 403 | 429 }>;
}): Promise<SameAdCheckRow[]> {
  const items = new Map<string, PricedItem[] | "missing" | "error">();
  for (const store of input.sampled) {
    const read = await input.read(store);
    if (read.kind === "stop") {
      break;
    }
    if (read.kind === "items") {
      items.set(store.id, read.items);
    } else if (read.kind === "missing") {
      items.set(store.id, "missing");
    } else {
      items.set(store.id, "error");
    }
  }
  const reference = input.sampled.find((store) => Array.isArray(items.get(store.id)));
  const referenceItems = reference ? (items.get(reference.id) as PricedItem[]) : null;
  const sampledIds = new Set(input.sampled.map((store) => store.id));
  const rows: SameAdCheckRow[] = [];
  for (const store of input.admitted) {
    if (!sampledIds.has(store.id)) {
      rows.push(promoRow(input.chain, store, "unconfirmed", null, "Not in this week's sample."));
      continue;
    }
    const read = items.get(store.id);
    if (read === undefined) {
      rows.push(promoRow(input.chain, store, "unconfirmed", null, "Check stopped before this store."));
      continue;
    }
    if (read === "error") {
      rows.push(promoRow(input.chain, store, "unconfirmed", null, "Promotions could not be read."));
      continue;
    }
    if (read === "missing" || read.length === 0) {
      rows.push(promoRow(input.chain, store, "missing", null, null));
      continue;
    }
    if (!reference || !referenceItems || store.id === reference.id) {
      rows.push(promoRow(input.chain, store, "same", 100, null));
      continue;
    }
    const overlap = promotionOverlapPercent(referenceItems, read);
    rows.push(
      promoRow(
        input.chain,
        store,
        overlap === null ? "missing" : overlap === 100 ? "same" : "different",
        overlap,
        null,
      ),
    );
  }
  return rows;
}

function promoRow(
  chain: SameAdChain,
  store: SameAdStore,
  match: SameAdMatch,
  overlapPercent: number | null,
  detail: string | null,
): SameAdCheckRow {
  return {
    chainId: chain.chainId,
    displayName: chain.displayName,
    mode: "store_promotions",
    zipCode: store.zipCode,
    storeId: store.id,
    match,
    groupKey: overlapPercent === null ? null : String(overlapPercent),
    flyerKey: null,
    validFrom: null,
    validThrough: null,
    overlapPercent,
    detail,
    shopperRanked: chain.shopperRanked,
    hasFlyer: false,
  };
}

function morningClauses(rows: readonly SameAdCheckRow[]): SameAdMorningClause[] {
  const byChain = new Map<string, SameAdCheckRow[]>();
  for (const row of rows) {
    const list = byChain.get(row.chainId) ?? [];
    list.push(row);
    byChain.set(row.chainId, list);
  }
  const clauses: SameAdMorningClause[] = [];
  for (const chainRows of byChain.values()) {
    const first = chainRows[0]!;
    if (first.mode === "flipp_regional") {
      const checked = chainRows.filter((row) => row.match !== "unconfirmed");
      clauses.push({
        displayName: first.displayName,
        mode: first.mode,
        sameCount: checked.filter((row) => row.match === "same").length,
        checkedCount: checked.length,
        groupCount: 0,
        overlapPercent: null,
        comparedStores: 0,
      });
      continue;
    }
    if (first.mode === "store_page") {
      const keys = new Set(
        chainRows
          .filter((row) => row.groupKey && (row.match === "same" || row.match === "different"))
          .map((row) => row.groupKey as string),
      );
      clauses.push({
        displayName: first.displayName,
        mode: first.mode,
        sameCount: 0,
        checkedCount: chainRows.length,
        groupCount: keys.size,
        overlapPercent: null,
        comparedStores: 0,
      });
      continue;
    }
    const overlaps = chainRows
      .map((row) => row.overlapPercent)
      .filter((value): value is number => value !== null);
    const compared = chainRows.filter(
      (row) => row.match === "same" || row.match === "different",
    ).length;
    clauses.push({
      displayName: first.displayName,
      mode: first.mode,
      sameCount: 0,
      checkedCount: chainRows.length,
      groupCount: 0,
      overlapPercent: overlaps.length === 0 ? null : Math.min(...overlaps),
      comparedStores: compared,
    });
  }
  return clauses;
}

function parkedLines(rows: readonly SameAdCheckRow[]): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const row of rows) {
    if (seen.has(row.chainId)) {
      continue;
    }
    const hasFlyer = rows.some((candidate) => candidate.chainId === row.chainId && candidate.hasFlyer);
    const line = parkedFlyerLine({
      displayName: row.displayName,
      shopperRanked: row.shopperRanked,
      hasFlyer,
    });
    seen.add(row.chainId);
    if (line) {
      lines.push(line);
    }
  }
  return lines;
}

export function formatSameAdRunLog(result: SameAdRunResult): string[] {
  const lines = [
    result.summary ?? "Same-ad check finished with nothing to compare.",
    ...result.parkedFlyerLines,
    `Requests: ${result.requestCount}. Time: ${result.durationMs} ms.`,
    "Prices were not copied. This check does not write price rows.",
  ];
  return lines;
}
