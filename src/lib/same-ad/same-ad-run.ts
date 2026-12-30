import type { FlippFlyerSummary } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import { selectFlyersForWeeklyAdPersist } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import { flyerZipClusterMemberSet } from "@/lib/geo/active-zip-clusters";
import { pickPrimaryWeeklyAdIngestStoreForChain } from "@/lib/weekly-ad-ingestion/weekly-ad-ingest-store-priority";
import {
  ANCHOR_PAGE_DID_NOT_FULLY_LOAD,
  DEFAULT_SAME_AD_OVERLAP_PERCENT,
  PAGE_DID_NOT_FULLY_LOAD,
  SKIPPED_THIS_WEEK,
  canonicalIdsByOverlap,
  compareFlyersForAdWeek,
  contentGroupKey,
  countAdGroupsByState,
  flyerCoveringAdWeek,
  matchStoreByNumber,
  overlapDetail,
  parkedFlyerLine,
  promotionOverlapPercent,
  rotateStoresForSample,
  rotationChangeoverCount,
  sameAdMorningLine,
  storeWasFullyChecked,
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
  latitude?: number | null;
  longitude?: number | null;
};

export type StorePageReadStats = {
  attempts: number;
  sectionsLoaded: number;
  sectionsTimedOut: number;
  elapsedMs: number;
  budgetMs: number;
};

export type StorePageAd =
  | {
      kind: "ad";
      items: PricedItem[];
      validFrom: string | null;
      validThrough: string | null;
      /** False when any section hit max-wait or returned zero cards. */
      fullyLoaded: boolean;
      pageRead?: StorePageReadStats;
    }
  | { kind: "missing"; pageRead?: StorePageReadStats }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string; pageRead?: StorePageReadStats };

export type StorePromotionAd =
  | { kind: "items"; items: PricedItem[] }
  | { kind: "missing" }
  | { kind: "unconfirmed"; detail: string }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type FlyerListRead =
  | { kind: "flyers"; flyers: FlippFlyerSummary[] }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type FlyerItemsRead =
  | { kind: "items"; items: PricedItem[] }
  | { kind: "stop"; status: 403 | 429 }
  | { kind: "error"; message: string };

export type SameAdFetchers = {
  listFlyers: (zipCode: string) => Promise<FlyerListRead>;
  /** One read per flyer id. The check caches the result and does not call this again for the same id. */
  readFlyerItems?: (flyerId: string, zipCode: string) => Promise<FlyerItemsRead>;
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
  sampleLogLines: string[];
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
  /** From `same_ad_settings.sample_per_run`. Preferred over `samplePerGroup`. */
  samplePerRun?: number;
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** From `same_ad_settings`. Falls back to the proposed default only when a caller omits it. */
  overlapSamePercent?: number;
  zipState?: ReadonlyMap<string, string>;
  /** Store ids that were fully checked last ad week. This week prefers the others. */
  priorCheckedStoreIds?: ReadonlySet<string>;
  /** Prior same-ad rows used to rotate by wait time and to put partial pages first. */
  history?: readonly {
    storeId: string;
    adWeek: string;
    match: string;
    detail: string | null;
  }[];
  /**
   * Store number `resolvePublixStoreForZip(anchorZip)` returned.
   * That is the store the weekly-ad adapter fetches for the anchor ZIP.
   */
  nightlyPublixStoreNumber?: string | null;
  pageRetryBudgetMs?: number;
  rotationStartedOn?: string | null;
}): Promise<SameAdRunResult> {
  const started = Date.now();
  const gapMs = input.gapMs ?? 0;
  const sleep = input.sleep ?? (async () => {});
  const samplePerGroup = input.samplePerRun ?? input.samplePerGroup ?? DEFAULT_SAMPLE;
  const overlapSamePercent = input.overlapSamePercent ?? DEFAULT_SAME_AD_OVERLAP_PERCENT;
  const zipState = input.zipState ?? new Map<string, string>();
  const priorCheckedStoreIds = input.priorCheckedStoreIds ?? new Set<string>();
  let requestCount = 0;
  let stoppedStatus: 403 | 429 | null = null;
  const rows: SameAdCheckRow[] = [];
  const mergesByChain = new Map<string, number>();
  const sampleLogLines: string[] = [];
  const pageRetryBudgetMs = input.pageRetryBudgetMs ?? 0;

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
    for (const chain of flippChains) {
      const built = await flippRows({
        chain,
        zipCodes: input.zipCodes,
        anchorZip: input.anchorZip,
        adWeek: input.adWeek,
        flyerLists,
        stopped: stoppedStatus !== null,
        overlapSamePercent,
        readItems: async (flyerId, zipCode) => {
          if (!input.fetchers.readFlyerItems) {
            return { kind: "error", message: "Flyer items were not read." };
          }
          return call(() => input.fetchers.readFlyerItems!(flyerId, zipCode));
        },
      });
      rows.push(...built.rows);
      mergesByChain.set(chain.chainId, built.contentMerges);
    }
  }

  if (stoppedStatus === null) {
    for (const chain of input.chains) {
      if (chain.mode !== "store_page" || stoppedStatus !== null) {
        continue;
      }
      rows.push(
        ...(await storePageRows({
          chain,
          stores: input.stores.filter((store) => store.chainId === chain.chainId),
          zipCodes: input.zipCodes,
          touchingByZip: input.touchingByZip,
          anchorZip: input.anchorZip,
          samplePerGroup,
          priorCheckedStoreIds,
          history: input.history ?? [],
          adWeek: input.adWeek,
          nightlyPublixStoreNumber: input.nightlyPublixStoreNumber ?? null,
          overlapSamePercent,
          read: (store) => call(() => input.fetchers.readStorePage(store, chain)),
          sampleLogLines,
          pageRetryBudgetMs,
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
      const sampled = rotateStoresForSample(
        admitted,
        samplePerGroup,
        priorCheckedStoreIds,
        null,
        rotationHintForStores(
          admitted,
          input.adWeek,
          samplePerGroup,
          input.history ?? [],
          priorCheckedStoreIds,
        ),
      ).picked;
      rows.push(
        ...(await promotionRows({
          chain,
          admitted,
          sampled,
          overlapSamePercent,
          read: (store) => call(() => input.fetchers.readStorePromotions(store, chain)),
        })),
      );
    }
  }

  const summary = sameAdMorningLine({
    clauses: morningClauses(rows, zipState, mergesByChain, {
      adWeek: input.adWeek,
      samplePerRun: samplePerGroup,
      history: input.history ?? [],
      stores: input.stores,
      rotationStartedOn: input.rotationStartedOn ?? null,
    }),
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
    sampleLogLines,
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

async function flippRows(input: {
  chain: SameAdChain;
  zipCodes: readonly string[];
  anchorZip: string;
  adWeek: string;
  flyerLists: ReadonlyMap<string, FlippFlyerSummary[] | "error">;
  stopped: boolean;
  overlapSamePercent: number;
  readItems: (
    flyerId: string,
    zipCode: string,
  ) => Promise<FlyerItemsRead | { kind: "stop"; status: 403 | 429 }>;
}): Promise<{ rows: SameAdCheckRow[]; contentMerges: number }> {
  const merchant = input.chain.flippMerchantName?.trim() ?? "";
  const flyersByZip = new Map<string, FlyerIdentity[]>();
  const blocked = new Map<string, { match: SameAdMatch; detail: string }>();
  for (const zipCode of input.zipCodes) {
    if (!merchant) {
      blocked.set(zipCode, { match: "unconfirmed", detail: "No Flipp merchant name on the chain." });
      continue;
    }
    const listed = input.flyerLists.get(zipCode);
    if (listed === undefined) {
      blocked.set(zipCode, {
        match: "unconfirmed",
        detail: input.stopped ? "Check stopped before this ZIP." : "Flyer list was not read.",
      });
      continue;
    }
    if (listed === "error") {
      blocked.set(zipCode, { match: "unconfirmed", detail: "Flyer list failed." });
      continue;
    }
    flyersByZip.set(zipCode, flyersForMerchant(listed, merchant));
  }

  const weekIds = new Set<string>();
  const zipForFlyer = new Map<string, string>();
  for (const zipCode of input.zipCodes) {
    if (blocked.has(zipCode)) {
      continue;
    }
    const flyer = flyerCoveringAdWeek(flyersByZip.get(zipCode) ?? [], input.adWeek);
    if (!flyer) {
      continue;
    }
    weekIds.add(flyer.flyerId);
    if (!zipForFlyer.has(flyer.flyerId)) {
      zipForFlyer.set(flyer.flyerId, zipCode);
    }
  }

  const itemsByFlyerId = new Map<string, PricedItem[]>();
  const failedFlyerIds = new Set<string>();
  if (weekIds.size > 1) {
    for (const flyerId of [...weekIds].sort((left, right) => left.localeCompare(right))) {
      const read = await input.readItems(flyerId, zipForFlyer.get(flyerId) ?? input.anchorZip);
      if (read.kind === "stop") {
        for (const pendingId of weekIds) {
          if (!itemsByFlyerId.has(pendingId)) {
            failedFlyerIds.add(pendingId);
          }
        }
        break;
      }
      if (read.kind === "error") {
        failedFlyerIds.add(flyerId);
        continue;
      }
      itemsByFlyerId.set(flyerId, read.items);
    }
  }

  const compared = compareFlyersForAdWeek({
    adWeek: input.adWeek,
    anchorZip: input.anchorZip,
    zipCodes: input.zipCodes.filter((zipCode) => !blocked.has(zipCode)),
    flyersByZip,
    itemsByFlyerId,
    failedFlyerIds,
    overlapSamePercent: input.overlapSamePercent,
  });
  const comparedByZip = new Map(compared.rows.map((row) => [row.zipCode, row]));
  const rows: SameAdCheckRow[] = [];
  for (const zipCode of input.zipCodes) {
    const block = blocked.get(zipCode);
    if (block) {
      rows.push(flippRow(input.chain, zipCode, block.match, null, block.detail));
      continue;
    }
    const row = comparedByZip.get(zipCode);
    if (!row) {
      rows.push(flippRow(input.chain, zipCode, "unconfirmed", null, "Flyer list was not read."));
      continue;
    }
    rows.push({
      ...flippRow(input.chain, zipCode, row.match, row.flyerKey, row.detail),
      groupKey: row.groupKey,
      validFrom: row.flyer?.validFrom ?? null,
      validThrough: row.flyer?.validThrough ?? null,
      overlapPercent: row.overlapPercent,
      hasFlyer: row.flyer !== null,
    });
  }
  return { rows, contentMerges: compared.contentMerges };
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
  zipCodes: readonly string[];
  touchingByZip: ReadonlyMap<string, readonly string[]>;
  anchorZip: string;
  samplePerGroup: number;
  priorCheckedStoreIds: ReadonlySet<string>;
  history: readonly {
    storeId: string;
    adWeek: string;
    match: string;
    detail: string | null;
  }[];
  adWeek: string;
  nightlyPublixStoreNumber: string | null;
  overlapSamePercent: number;
  read: (store: SameAdStore) => Promise<StorePageAd | { kind: "stop"; status: 403 | 429 }>;
  sampleLogLines: string[];
  pageRetryBudgetMs: number;
}): Promise<SameAdCheckRow[]> {
  const cluster = flyerZipClusterMemberSet({
    flyerZipCode: input.anchorZip,
    activeZipCodes: input.zipCodes,
    touchingByActiveZip: input.touchingByZip,
  });
  const inCluster = input.stores.filter((store) => cluster.has(store.zipCode));
  const numbered = matchStoreByNumber(inCluster, input.nightlyPublixStoreNumber);
  let anchor: SameAdStore | null = numbered;
  if (!anchor && input.nightlyPublixStoreNumber && input.chain.weeklyAdAdapter === "publix-weekly-ad") {
    anchor = {
      id: `publix-nightly-${input.nightlyPublixStoreNumber}`,
      chainId: input.chain.chainId,
      zipCode: input.anchorZip,
      sourceStoreId: input.nightlyPublixStoreNumber,
    };
  }
  if (!anchor && !input.nightlyPublixStoreNumber && inCluster.length > 0) {
    const primary = pickPrimaryWeeklyAdIngestStoreForChain(
      inCluster.map((store) => ({ id: store.id, name: store.id, chain: "publix" })),
    );
    anchor = inCluster.find((store) => store.id === primary.id) ?? null;
  }

  const preferredAnchorId = anchor?.id ?? null;
  const universe = anchor && !input.stores.some((store) => store.id === preferredAnchorId)
    ? [anchor, ...input.stores]
    : [...input.stores];
  const rotation = rotateStoresForSample(
    universe,
    input.samplePerGroup,
    input.priorCheckedStoreIds,
    null,
    rotationHintForStores(
      universe,
      input.adWeek,
      input.samplePerGroup,
      input.history,
      input.priorCheckedStoreIds,
    ),
  );
  const picked = rotation.picked;
  const skipped = rotation.skipped;
  if (preferredAnchorId && !picked.some((store) => store.id === preferredAnchorId)) {
    anchor = picked[0] ?? anchor;
  }

  const reads = new Map<string, Exclude<StorePageAd, { kind: "stop" }>>();
  for (const store of picked) {
    const read = await input.read(store);
    if (read.kind === "stop") {
      break;
    }
    reads.set(store.id, read);
    input.sampleLogLines.push(
      formatStorePageSampleLog(store.id, read, input.pageRetryBudgetMs),
    );
  }

  const anchorRead = anchor ? reads.get(anchor.id) : undefined;
  const anchorIncomplete = anchorRead?.kind === "ad" && anchorRead.fullyLoaded === false;
  const anchorItems = anchorRead?.kind === "ad" && anchorRead.fullyLoaded ? anchorRead.items : null;
  const comparable = new Map<string, PricedItem[]>();
  if (anchor && anchorItems) {
    comparable.set(anchor.id, anchorItems);
  }
  for (const store of picked) {
    if (store.id === anchor?.id) {
      continue;
    }
    const read = reads.get(store.id);
    if (read?.kind === "ad" && read.fullyLoaded && !anchorIncomplete) {
      comparable.set(store.id, read.items);
    }
  }
  const canonical = canonicalIdsByOverlap({
    ids: [...comparable.keys()],
    itemsById: comparable,
    overlapSamePercent: input.overlapSamePercent,
    preferredId: anchor?.id ?? null,
  });

  const rows: SameAdCheckRow[] = [];
  const skippedIds = new Set(skipped.map((store) => store.id));
  for (const store of universe) {
    if (skippedIds.has(store.id)) {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, SKIPPED_THIS_WEEK));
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
    if (read.kind === "ad" && !read.fullyLoaded) {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, PAGE_DID_NOT_FULLY_LOAD));
      continue;
    }
    if (read.kind === "missing") {
      rows.push(pageRow(input.chain, store, "missing", null, null, null));
      continue;
    }
    if (read.kind !== "ad") {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, "Page was not read."));
      continue;
    }
    if (anchorIncomplete && store.id !== anchor?.id) {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, null, ANCHOR_PAGE_DID_NOT_FULLY_LOAD));
      continue;
    }
    if (!anchor) {
      rows.push(
        pageRow(
          input.chain,
          store,
          "unconfirmed",
          null,
          { validFrom: read.validFrom, validThrough: read.validThrough },
          "No anchor store in the anchor cluster.",
        ),
      );
      continue;
    }
    const validity = { validFrom: read.validFrom, validThrough: read.validThrough };
    if (store.id === anchor.id) {
      rows.push(pageRow(input.chain, store, "same", contentGroupKey(anchor.id), validity, null, null));
      continue;
    }
    if (!anchorItems) {
      rows.push(pageRow(input.chain, store, "unconfirmed", null, validity, "Anchor page had no items.", null));
      continue;
    }
    const overlap = promotionOverlapPercent(anchorItems, read.items);
    const groupKey = contentGroupKey(canonical.get(store.id) ?? store.id);
    if (overlap === null) {
      rows.push(pageRow(input.chain, store, "missing", null, validity, null, null));
      continue;
    }
    if (overlap >= input.overlapSamePercent) {
      rows.push(pageRow(input.chain, store, "same", groupKey, validity, overlapDetail(overlap), overlap));
      continue;
    }
    rows.push(pageRow(input.chain, store, "different", groupKey, validity, overlapDetail(overlap), overlap));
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
  overlapPercent: number | null = null,
): SameAdCheckRow {
  return {
    chainId: chain.chainId,
    displayName: chain.displayName,
    mode: "store_page",
    zipCode: store.zipCode,
    storeId: store.id,
    match,
    groupKey,
    flyerKey: null,
    validFrom: validity?.validFrom ?? null,
    validThrough: validity?.validThrough ?? null,
    overlapPercent,
    detail,
    shopperRanked: chain.shopperRanked,
    hasFlyer: match === "same" || match === "different",
  };
}

async function promotionRows(input: {
  chain: SameAdChain;
  admitted: readonly SameAdStore[];
  sampled: readonly SameAdStore[];
  overlapSamePercent: number;
  read: (store: SameAdStore) => Promise<StorePromotionAd | { kind: "stop"; status: 403 | 429 }>;
}): Promise<SameAdCheckRow[]> {
  if (input.admitted.length === 0) {
    return [
      promoRow(
        input.chain,
        { id: "", chainId: input.chain.chainId, zipCode: "", sourceStoreId: null },
        "unconfirmed",
        null,
        "No admitted stores to resolve.",
        null,
      ),
    ];
  }
  const items = new Map<string, PricedItem[] | "missing" | { error: string }>();
  for (const store of input.sampled) {
    const read = await input.read(store);
    if (read.kind === "stop") {
      break;
    }
    if (read.kind === "items") {
      items.set(store.id, read.items);
    } else if (read.kind === "missing") {
      items.set(store.id, "missing");
    } else if (read.kind === "unconfirmed") {
      items.set(store.id, { error: read.detail });
    } else {
      items.set(store.id, { error: read.message });
    }
  }
  const loaded = new Map<string, PricedItem[]>();
  for (const [storeId, value] of items) {
    if (Array.isArray(value) && value.length > 0) {
      loaded.set(storeId, value);
    }
  }
  const reference = input.sampled.find((store) => loaded.has(store.id));
  const canonical = canonicalIdsByOverlap({
    ids: [...loaded.keys()],
    itemsById: loaded,
    overlapSamePercent: input.overlapSamePercent,
    preferredId: reference?.id ?? null,
  });
  const sampledIds = new Set(input.sampled.map((store) => store.id));
  const rows: SameAdCheckRow[] = [];
  for (const store of input.admitted) {
    if (!sampledIds.has(store.id)) {
      rows.push(promoRow(input.chain, store, "unconfirmed", null, SKIPPED_THIS_WEEK, null));
      continue;
    }
    const read = items.get(store.id);
    if (read === undefined) {
      rows.push(promoRow(input.chain, store, "unconfirmed", null, "Check stopped before this store.", null));
      continue;
    }
    if (!Array.isArray(read)) {
      if (read === "missing") {
        rows.push(promoRow(input.chain, store, "missing", null, null, null));
      } else {
        rows.push(promoRow(input.chain, store, "unconfirmed", null, read.error, null));
      }
      continue;
    }
    if (read.length === 0) {
      rows.push(promoRow(input.chain, store, "missing", null, null, null));
      continue;
    }
    if (!reference || store.id === reference.id) {
      rows.push(
        promoRow(input.chain, store, "same", 100, null, contentGroupKey(canonical.get(store.id) ?? store.id)),
      );
      continue;
    }
    const overlap = promotionOverlapPercent(loaded.get(reference.id) ?? [], read);
    const groupKey = contentGroupKey(canonical.get(store.id) ?? store.id);
    if (overlap === null) {
      rows.push(promoRow(input.chain, store, "missing", null, null, null));
      continue;
    }
    if (overlap >= input.overlapSamePercent) {
      rows.push(promoRow(input.chain, store, "same", overlap, overlapDetail(overlap), groupKey));
      continue;
    }
    rows.push(promoRow(input.chain, store, "different", overlap, overlapDetail(overlap), groupKey));
  }
  return rows;
}

function promoRow(
  chain: SameAdChain,
  store: SameAdStore,
  match: SameAdMatch,
  overlapPercent: number | null,
  detail: string | null,
  groupKey: string | null,
): SameAdCheckRow {
  return {
    chainId: chain.chainId,
    displayName: chain.displayName,
    mode: "store_promotions",
    zipCode: store.zipCode,
    storeId: store.id,
    match,
    groupKey,
    flyerKey: null,
    validFrom: null,
    validThrough: null,
    overlapPercent,
    detail,
    shopperRanked: chain.shopperRanked,
    hasFlyer: false,
  };
}

function rotationHintForStores(
  stores: readonly SameAdStore[],
  adWeek: string,
  samplePerRun: number,
  history: readonly {
    storeId: string;
    adWeek: string;
    match: string;
    detail: string | null;
  }[],
  priorCheckedIds: ReadonlySet<string>,
): {
  retryFirstIds: Set<string>;
  lastFullCheckWeek: Map<string, string>;
  fullyCheckedInWindowIds: Set<string>;
} {
  const storeIds = new Set(stores.map((store) => store.id));
  const window = rotationChangeoverCount(stores.length, samplePerRun);
  const windowStart = shiftAdWeek(adWeek, -(window - 1) * 7);
  const lastFullCheckWeek = new Map<string, string>();
  const fullyCheckedInWindowIds = new Set<string>();
  const latestByStore = new Map<string, { adWeek: string; match: string; detail: string | null }>();
  if (history.length === 0) {
    for (const storeId of priorCheckedIds) {
      if (storeIds.has(storeId)) {
        fullyCheckedInWindowIds.add(storeId);
        lastFullCheckWeek.set(storeId, shiftAdWeek(adWeek, -7));
      }
    }
  }
  for (const row of history) {
    if (!storeIds.has(row.storeId)) {
      continue;
    }
    const previous = latestByStore.get(row.storeId);
    if (!previous || row.adWeek > previous.adWeek) {
      latestByStore.set(row.storeId, row);
    }
    if (!storeWasFullyChecked(row.match, row.detail)) {
      continue;
    }
    const last = lastFullCheckWeek.get(row.storeId);
    if (!last || row.adWeek > last) {
      lastFullCheckWeek.set(row.storeId, row.adWeek);
    }
    if (row.adWeek >= windowStart) {
      fullyCheckedInWindowIds.add(row.storeId);
    }
  }
  const retryFirstIds = new Set<string>();
  for (const [storeId, row] of latestByStore) {
    if (row.detail === PAGE_DID_NOT_FULLY_LOAD) {
      retryFirstIds.add(storeId);
    }
  }
  return { retryFirstIds, lastFullCheckWeek, fullyCheckedInWindowIds };
}

function shiftAdWeek(adWeek: string, days: number): string {
  const date = new Date(`${adWeek}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function morningClauses(
  rows: readonly SameAdCheckRow[],
  zipState: ReadonlyMap<string, string>,
  mergesByChain: ReadonlyMap<string, number>,
  rotation: {
    adWeek: string;
    samplePerRun: number;
    history: readonly {
      storeId: string;
      adWeek: string;
      match: string;
      detail: string | null;
    }[];
    stores: readonly SameAdStore[];
    rotationStartedOn: string | null;
  },
): SameAdMorningClause[] {
  const byChain = new Map<string, SameAdCheckRow[]>();
  for (const row of rows) {
    const list = byChain.get(row.chainId) ?? [];
    list.push(row);
    byChain.set(row.chainId, list);
  }
  const clauses: SameAdMorningClause[] = [];
  for (const chainRows of byChain.values()) {
    const first = chainRows[0]!;
    const zipsByGroup = new Map<string, string[]>();
    for (const row of chainRows) {
      if (!row.groupKey || (row.match !== "same" && row.match !== "different")) {
        continue;
      }
      const zipCode = row.zipCode || row.storeId;
      const list = zipsByGroup.get(row.groupKey) ?? [];
      if (row.zipCode) {
        list.push(row.zipCode);
      } else if (zipCode) {
        list.push(zipCode);
      }
      zipsByGroup.set(row.groupKey, list);
    }
    const chainStores = rotation.stores.filter((store) => store.chainId === first.chainId);
    const rotationLine =
      first.mode === "flipp_regional"
        ? {}
        : rotationCoverage({
            chainId: first.chainId,
            stores: chainStores,
            rows: chainRows,
            adWeek: rotation.adWeek,
            samplePerRun: rotation.samplePerRun,
            history: rotation.history,
            rotationStartedOn: rotation.rotationStartedOn,
          });
    clauses.push({
      displayName: first.displayName,
      mode: first.mode,
      sameCount: chainRows.filter((row) => row.match === "same").length,
      differentCount: chainRows.filter((row) => row.match === "different").length,
      missingCount: chainRows.filter((row) => row.match === "missing").length,
      unconfirmedCount: chainRows.filter((row) => row.match === "unconfirmed").length,
      groupCount: zipsByGroup.size,
      groupsByState: countAdGroupsByState({ zipsByGroup, zipState }),
      contentMerges: mergesByChain.get(first.chainId) ?? 0,
      skippedStoreIds: chainRows
        .filter((row) => row.detail === SKIPPED_THIS_WEEK && row.storeId)
        .map((row) => row.storeId),
      ...rotationLine,
    });
  }
  return clauses;
}

function rotationCoverage(input: {
  chainId: string;
  stores: readonly SameAdStore[];
  rows: readonly SameAdCheckRow[];
  adWeek: string;
  samplePerRun: number;
  history: readonly {
    storeId: string;
    adWeek: string;
    match: string;
    detail: string | null;
  }[];
  rotationStartedOn: string | null;
}): {
  rotationChecked: number;
  rotationTotal: number;
  rotationChangeovers: number;
  rotationOverdue: boolean;
  rotationStarting: boolean;
} {
  const total = input.stores.length;
  const changeovers = rotationChangeoverCount(total, input.samplePerRun);
  const windowStart = shiftAdWeek(input.adWeek, -(changeovers - 1) * 7);
  const checked = new Set<string>();
  const lastFull = new Map<string, string>();
  for (const row of input.history) {
    if (!input.stores.some((store) => store.id === row.storeId)) {
      continue;
    }
    if (!storeWasFullyChecked(row.match, row.detail)) {
      continue;
    }
    const previous = lastFull.get(row.storeId);
    if (!previous || row.adWeek > previous) {
      lastFull.set(row.storeId, row.adWeek);
    }
    if (row.adWeek >= windowStart) {
      checked.add(row.storeId);
    }
  }
  for (const row of input.rows) {
    if (!row.storeId || !storeWasFullyChecked(row.match, row.detail)) {
      continue;
    }
    checked.add(row.storeId);
    lastFull.set(row.storeId, input.adWeek);
  }
  const overdueAfter = shiftAdWeek(input.adWeek, -changeovers * 7);
  const startedOn = input.rotationStartedOn;
  const historySinceStart = startedOn
    ? input.history.filter((row) => row.adWeek >= startedOn)
    : input.history;
  const priorWeeks = new Set(
    historySinceStart
      .filter((row) => input.stores.some((store) => store.id === row.storeId))
      .map((row) => row.adWeek),
  );
  const changeoversSinceStart = startedOn
    ? weeksBetween(startedOn, input.adWeek) + 1
    : priorWeeks.size + 1;
  const rotationStarting = Boolean(startedOn) && changeoversSinceStart < changeovers;
  const rotationOverdue =
    !rotationStarting &&
    input.stores.some((store) => {
      const last = lastFull.get(store.id);
      if (last && (!startedOn || last >= startedOn)) {
        return last < overdueAfter;
      }
      return priorWeeks.size >= changeovers;
    });
  return {
    rotationChecked: input.stores.filter((store) => checked.has(store.id)).length,
    rotationTotal: total,
    rotationChangeovers: changeovers,
    rotationOverdue,
    rotationStarting,
  };
}

function weeksBetween(startWeek: string, adWeek: string): number {
  const start = Date.parse(`${startWeek}T00:00:00Z`);
  const current = Date.parse(`${adWeek}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(current) || current < start) {
    return 0;
  }
  return Math.floor((current - start) / (7 * 24 * 60 * 60 * 1000));
}

function formatStorePageSampleLog(
  storeId: string,
  read: Exclude<StorePageAd, { kind: "stop" }>,
  budgetMs: number,
): string {
  const stats = "pageRead" in read ? read.pageRead : undefined;
  const attempts = stats?.attempts ?? 1;
  const sectionsLoaded = stats?.sectionsLoaded ?? 0;
  const sectionsTimedOut = stats?.sectionsTimedOut ?? 0;
  const elapsedMs = stats?.elapsedMs ?? 0;
  const budget = stats?.budgetMs ?? budgetMs;
  const result =
    read.kind === "ad"
      ? read.fullyLoaded
        ? "loaded"
        : PAGE_DID_NOT_FULLY_LOAD
      : read.kind === "missing"
        ? "missing"
        : read.message;
  return `[same-ad] ${storeId}: attempts ${attempts}; sections loaded ${sectionsLoaded}, timed out ${sectionsTimedOut}; ${elapsedMs} of ${budget} ms; ${result}`;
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
      flippLookup: row.mode === "flipp_regional",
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
    ...result.sampleLogLines,
    `Requests: ${result.requestCount}. Time: ${result.durationMs} ms.`,
    "Prices were not copied. This check does not write price rows.",
  ];
  return lines;
}
