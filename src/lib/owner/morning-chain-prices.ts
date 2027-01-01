import { inferStoreChainFromCatalog } from "@/lib/chain-rollout-policy";
import { getDbPool } from "@/lib/db";
import { queryRankedPriceFreshness } from "@/lib/ingest/ingest-freshness-heartbeat";
import { loadCatalogStores } from "@/lib/market-catalog-repository";
import {
  loadActiveZipScopeSnapshot,
  loadInScopeStoreIds,
  storeBelongsToActiveZip,
} from "@/lib/active-zip-scope";
import type { MorningChainPriceFact } from "@/lib/owner/morning-report";
import { getRankedPriceSourceKind, RANKED_PRICE_SOURCE_SQL_FILTER } from "@/lib/price-source-policy";
import {
  RANKED_PRICE_THROUGH_ONLY_SQL_FILTER,
  rankedPriceVisibilitySql,
  rankedPriceWindowSql,
} from "@/lib/ranked-price-cache-policy";
import { logServerError } from "@/lib/server-log";
import { isWeeklyAdChain } from "@/lib/weekly-ad-ingestion/weekly-ad-chain-registry";

export type MorningChainRegistryRow = {
  chainId: string;
  displayName: string;
  saleSource: boolean;
  sortOrder: number;
  priceMissReason?: string | null;
  shopperRanked?: boolean;
  priceGraduated?: boolean;
  pricedGoodNights?: number;
};

/** Map a ranked price source onto a chain and whether the row is official or a flyer. */
export function priceSourceFreshnessKind(
  sourceName: string,
): { chainId: string; kind: "official" | "flyer" } | null {
  const kind = getRankedPriceSourceKind(sourceName);
  if (kind === "official-online") {
    const chainId = sourceName.replace(/-(?:official|online)-api$/, "");
    return chainId ? { chainId, kind: "official" } : null;
  }
  if (kind === "weekly-ad") {
    const chainId = sourceName.replace(/-weekly-ad-scrape$/, "");
    return chainId ? { chainId, kind: "flyer" } : null;
  }
  return null;
}

export function assembleMorningChainPriceFacts(input: {
  registry: readonly MorningChainRegistryRow[];
  admittedChainIds: ReadonlySet<string>;
  freshBySource: readonly { sourceName: string; freshCount: number }[];
  /** Shopper-visible rows. When set, rows per store uses this instead of every fresh row. */
  visibleBySource?: readonly { sourceName: string; freshCount: number }[];
  /** Rows whose start is still in the future. */
  startingLaterBySource?: readonly { sourceName: string; freshCount: number }[];
  admittedStoreCounts?: ReadonlyMap<string, number>;
  catalogStoreCounts?: ReadonlyMap<string, number>;
  flyerSeenAgainChainIds?: ReadonlySet<string>;
  storeLocatorResolvedChainIds?: ReadonlySet<string>;
}): MorningChainPriceFact[] {
  const freshOfficial = new Map<string, number>();
  const freshFlyer = new Map<string, number>();
  const visible = new Map<string, number>();
  const startingLater = new Map<string, number>();
  for (const row of input.freshBySource) {
    const parsed = priceSourceFreshnessKind(row.sourceName);
    if (!parsed) {
      continue;
    }
    const target = parsed.kind === "official" ? freshOfficial : freshFlyer;
    target.set(parsed.chainId, (target.get(parsed.chainId) ?? 0) + row.freshCount);
  }
  addSourceCounts(visible, input.visibleBySource ?? input.freshBySource);
  addSourceCounts(startingLater, input.startingLaterBySource ?? []);

  return [...input.registry]
    .sort(
      (left, right) =>
        left.sortOrder - right.sortOrder ||
        left.displayName.localeCompare(right.displayName),
    )
    .map((row) => {
      const freshOfficialCount = freshOfficial.get(row.chainId) ?? 0;
      const freshFlyerCount = freshFlyer.get(row.chainId) ?? 0;
      const fact: MorningChainPriceFact = {
        displayName: row.displayName.trim(),
        chainId: row.chainId,
        admittedStore: input.admittedChainIds.has(row.chainId),
        saleSource: row.saleSource,
        freshOfficialCount,
        freshFlyerCount,
      };
      if (row.priceMissReason) {
        fact.priceMissReason = row.priceMissReason;
      }
      if (row.priceGraduated !== undefined) {
        fact.priceGraduated = row.priceGraduated;
        fact.pricedGoodNights = row.pricedGoodNights ?? 0;
      }
      if (input.flyerSeenAgainChainIds?.has(row.chainId)) {
        fact.flyerSeenAgain = true;
      }
      if (input.storeLocatorResolvedChainIds?.has(row.chainId)) {
        fact.storeLocatorResolved = true;
      }
      if (input.catalogStoreCounts) {
        fact.shopperRanked = row.shopperRanked === true;
        fact.catalogStoreCount = input.catalogStoreCounts.get(row.chainId) ?? 0;
      }
      const storeCount = input.admittedStoreCounts?.get(row.chainId) ?? 0;
      if (storeCount > 0) {
        fact.rowsPerStore = Math.round((visible.get(row.chainId) ?? 0) / storeCount);
        const laterPerStore = Math.round((startingLater.get(row.chainId) ?? 0) / storeCount);
        if (laterPerStore > 0) {
          fact.startingLaterPerStore = laterPerStore;
        }
      }
      return fact;
    });
}

function addSourceCounts(
  target: Map<string, number>,
  rows: readonly { sourceName: string; freshCount: number }[],
) {
  for (const row of rows) {
    const parsed = priceSourceFreshnessKind(row.sourceName);
    if (!parsed) {
      continue;
    }
    target.set(parsed.chainId, (target.get(parsed.chainId) ?? 0) + row.freshCount);
  }
}

export async function loadMorningChainPriceFacts(input: {
  activeZipCodes: readonly string[];
}): Promise<MorningChainPriceFact[]> {
  const pool = getDbPool();
  const registryResult = await pool.query<{
    chain_id: string;
    display_name: string;
    sale_discovery_strategy: string;
    sort_order: number;
    shopper_ranked: boolean;
    price_graduated: boolean;
    priced_good_nights: number;
  }>(
    `
      select
        chain_id,
        display_name,
        sale_discovery_strategy,
        sort_order,
        shopper_ranked,
        price_graduated,
        priced_good_nights
      from chain_registry
      order by sort_order asc, display_name asc
    `,
  );
  const freshness = await queryRankedPriceFreshness(pool);
  const shopperCounts = await loadShopperPriceCounts(pool);
  const admitted = await listAdmittedChains(input.activeZipCodes);
  const missReasons = await loadPriceMissReasons(pool);
  const parkedSignals = await loadParkedSameAdSignals(pool);
  return assembleMorningChainPriceFacts({
    registry: registryResult.rows.map((row) => ({
      chainId: row.chain_id,
      displayName: row.display_name,
      saleSource: row.sale_discovery_strategy.trim().toLowerCase() !== "none",
      sortOrder: row.sort_order,
      shopperRanked: row.shopper_ranked === true,
      priceGraduated: row.price_graduated === true,
      pricedGoodNights: Number(row.priced_good_nights) || 0,
      priceMissReason: missReasons.get(row.chain_id) ?? null,
    })),
    admittedChainIds: admitted.ids,
    admittedStoreCounts: admitted.storeCounts,
    catalogStoreCounts: admitted.catalogStoreCounts,
    freshBySource: freshness.bySource,
    visibleBySource: shopperCounts.visibleBySource,
    startingLaterBySource: shopperCounts.startingLaterBySource,
    flyerSeenAgainChainIds: parkedSignals.flyerSeenAgain,
    storeLocatorResolvedChainIds: parkedSignals.storeLocatorResolved,
  });
}

/**
 * Rows a shopper read can return, and rows that start later.
 * Both counts use rankedPriceVisibilitySql, the same rule as the purge and
 * the ranked read. A null start stays visible when that rule keeps the row.
 */
async function loadShopperPriceCounts(pool: ReturnType<typeof getDbPool>): Promise<{
  visibleBySource: { sourceName: string; freshCount: number }[];
  startingLaterBySource: { sourceName: string; freshCount: number }[];
}> {
  const windowSql = await rankedPriceWindowSql(pool);
  const inScopeStoreIds = await loadInScopeStoreIds("morning-chain-prices");
  const result = await pool.query<{
    source_name: string;
    visible_count: number;
    later_count: number;
  }>(
    `
      select
        source_name,
        count(*) filter (
          where ${windowSql}
            and ${rankedPriceVisibilitySql()}
        )::int as visible_count,
        count(*) filter (
          where valid_from > now()
            and ${RANKED_PRICE_THROUGH_ONLY_SQL_FILTER}
            and ${rankedPriceVisibilitySql()}
        )::int as later_count
      from price_observations
      where in_stock = true
        and (${RANKED_PRICE_SOURCE_SQL_FILTER})
        and store_id = any($1::text[])
      group by source_name
    `,
    [inScopeStoreIds],
  );
  return {
    visibleBySource: result.rows.map((row) => ({
      sourceName: row.source_name,
      freshCount: Number(row.visible_count),
    })),
    startingLaterBySource: result.rows.map((row) => ({
      sourceName: row.source_name,
      freshCount: Number(row.later_count),
    })),
  };
}

/**
 * Last miss reason per chain. A database that has not applied 043 yet
 * returns an empty map so the note still uses the generic sentence.
 */
/**
 * A parked Flipp chain with a flyer, or a parked store-locator chain that
 * resolved a store, on a check from this ad week or the last eight days.
 */
async function loadParkedSameAdSignals(
  pool: ReturnType<typeof getDbPool>,
): Promise<{ flyerSeenAgain: Set<string>; storeLocatorResolved: Set<string> }> {
  const empty = { flyerSeenAgain: new Set<string>(), storeLocatorResolved: new Set<string>() };
  try {
    const { currentAdWeek } = await import("@/lib/same-ad/same-ad-group");
    const { readBusinessTimeZone } = await import("@/lib/business-time-zone");
    const adWeek = currentAdWeek(new Date(), readBusinessTimeZone());
    const result = await pool.query<{
      chain_id: string;
      mode: string;
      has_flyer: boolean;
      resolved: boolean;
    }>(
      `
        with latest as (
          select ad_week, checked_at
          from same_ad_runs
          order by checked_at desc
          limit 1
        )
        select
          checks.chain_id,
          checks.mode,
          bool_or(checks.has_flyer) as has_flyer,
          bool_or(checks.match_vs_anchor in ('same', 'different')) as resolved
        from same_ad_checks as checks
        join latest on latest.ad_week = checks.ad_week
        where latest.ad_week = $1::date
           or latest.checked_at >= now() - interval '8 days'
        group by checks.chain_id, checks.mode
      `,
      [adWeek],
    );
    for (const row of result.rows) {
      if (row.mode === "flipp_regional" && row.has_flyer) {
        empty.flyerSeenAgain.add(row.chain_id);
      }
      if (
        (row.mode === "store_promotions" || row.mode === "store_page") &&
        row.resolved
      ) {
        empty.storeLocatorResolved.add(row.chain_id);
      }
    }
    return empty;
  } catch (error) {
    logServerError("morning-report.parked-same-ad", error);
    return { flyerSeenAgain: new Set(), storeLocatorResolved: new Set() };
  }
}

async function loadPriceMissReasons(
  pool: ReturnType<typeof getDbPool>,
): Promise<Map<string, string>> {
  try {
    const result = await pool.query<{ chain: string; price_miss_reason: string }>(
      `
        select distinct on (chain) chain, price_miss_reason
        from weekly_ad_flyer_hashes
        where price_miss_reason is not null
          and btrim(price_miss_reason) <> ''
        order by chain, case when group_key = 'anchor' then 0 else 1 end, recorded_at desc
      `,
    );
    return new Map(
      result.rows
        .filter((row) => row.chain && row.price_miss_reason)
        .map((row) => [row.chain, row.price_miss_reason.trim()]),
    );
  } catch (error) {
    logServerError("morning-report.price-miss-reason", error);
    return new Map();
  }
}

/**
 * Chains with a catalog store inside an active ZIP's ingest fence.
 * Same fence the weekly-ad night uses. This walk is separate from that script.
 */
async function listAdmittedChains(
  activeZipCodes: readonly string[],
): Promise<{
  ids: Set<string>;
  storeCounts: Map<string, number>;
  catalogStoreCounts: Map<string, number>;
}> {
  const ids = new Set<string>();
  const storesByChain = new Map<string, Set<string>>();
  const catalogStoreCounts = new Map<string, number>();
  const stores = await loadCatalogStores();
  const scope = await loadActiveZipScopeSnapshot();
  for (const store of stores) {
    const chain = inferStoreChainFromCatalog(store);
    if (!isWeeklyAdChain(chain)) {
      continue;
    }
    catalogStoreCounts.set(chain, (catalogStoreCounts.get(chain) ?? 0) + 1);
  }
  for (const store of stores) {
    if (!activeZipCodes.some((zipCode) => storeBelongsToActiveZip(store, zipCode, scope))) {
      continue;
    }
    const chain = inferStoreChainFromCatalog(store);
    if (!isWeeklyAdChain(chain)) {
      continue;
    }
    ids.add(chain);
    const seen = storesByChain.get(chain) ?? new Set<string>();
    seen.add(store.id);
    storesByChain.set(chain, seen);
  }
  const storeCounts = new Map<string, number>();
  for (const [chain, seen] of storesByChain) {
    storeCounts.set(chain, seen.size);
  }
  return { ids, storeCounts, catalogStoreCounts };
}

export function logMorningChainPriceFailure(error: unknown) {
  logServerError("morning-report.chain-prices", error);
}

/** Chains whose flyer was seen again without rewriting the first observation. */
export async function loadUnchangedWeeklyAdSummary(): Promise<{
  chainCount: number;
  since: Date | null;
} | null> {
  try {
    const result = await getDbPool().query<{
      chain_count: string | number;
      since: Date | null;
    }>(
      `
        select
          count(distinct source_name)::int as chain_count,
          min(observed_at) as since
        from price_observations
        where in_stock = true
          and (${RANKED_PRICE_SOURCE_SQL_FILTER})
          and last_verified_at >= now() - interval '24 hours'
          and observed_at < now() - interval '24 hours'
      `,
    );
    const chainCount = Number(result.rows[0]?.chain_count ?? 0);
    if (chainCount <= 0) {
      return null;
    }
    return {
      chainCount,
      since: result.rows[0]?.since ?? null,
    };
  } catch (error) {
    logServerError("morning-report.unchanged-ads", error);
    return null;
  }
}
