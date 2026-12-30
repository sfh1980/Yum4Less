import { listActiveMarketZipCodes } from "@/lib/active-markets";
import { getDbPool } from "@/lib/db";
import { flyerZipClusterMemberSet } from "@/lib/geo/active-zip-clusters";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  loadMissingActiveZipOutlines,
  loadRecentMassDropGuardEvents,
  resolveStoreActiveZip,
} from "@/lib/active-zip-scope";
import {
  groceryMergeChainsFromRegistry,
  knownChainForExistingStore,
} from "@/lib/grocery-file-same-chain-merge";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import type { ChainRegistryRow } from "@/lib/owner/store-coverage";

export type MorningScopeInvariantFacts = {
  outsideActiveZipPricedLastDay: number;
  inScopeZeroRowStores: number;
  inScopeZeroRowByChain: Array<{ chainId: string; displayName: string; count: number }>;
  inScopeNoPriceSourceStores: number;
  missingOutlineZipCodes: string[];
  massDropGuardEvents: Array<{
    jobName: string;
    pricedStoreCount: number;
    dropStoreCount: number;
  }>;
};

export function chainHasActivePricePath(
  row: Pick<
    ChainRegistryRow,
    "weeklyAdEligible" | "shopperRanked" | "promotionBlocked" | "officialPricingAdapter"
  >,
): boolean {
  const official = Boolean(row.officialPricingAdapter?.trim());
  const weeklyAd = row.weeklyAdEligible && row.shopperRanked && !row.promotionBlocked;
  return official || weeklyAd;
}

export function morningScopeInvariantLines(
  facts: MorningScopeInvariantFacts,
): { lines: string[]; needsAttention: boolean } {
  const outside = facts.outsideActiveZipPricedLastDay;
  const zero = facts.inScopeZeroRowStores;
  const byChain = facts.inScopeZeroRowByChain ?? [];
  const noSource = facts.inScopeNoPriceSourceStores ?? 0;
  const missing = facts.missingOutlineZipCodes ?? [];
  const guardEvents = facts.massDropGuardEvents ?? [];
  const chainBits = byChain
    .filter((entry) => entry.count > 0)
    .map((entry) => `${entry.displayName} ${entry.count}`)
    .join(", ");
  const zeroLine = chainBits
    ? `In-scope stores with 0 rows on chains that have a price path: ${zero} (${chainBits}).`
    : `In-scope stores with 0 rows on chains that have a price path: ${zero}.`;
  const lines = [
    `Stores outside active ZIPs with prices fetched in the last day: ${outside}.`,
    zeroLine,
    `In-scope stores with no price source: ${noSource}.`,
  ];
  for (const zip of missing) {
    lines.push(`ZIP ${zip} has no saved outline.`);
  }
  for (const event of guardEvents) {
    lines.push(
      `${event.jobName} kept ${event.dropStoreCount} of ${event.pricedStoreCount} stores priced in the last 2 days because the active-ZIP rule would drop more than the allowed share.`,
    );
  }
  return {
    lines,
    needsAttention:
      outside > 0 || zero > 0 || missing.length > 0 || guardEvents.length > 0,
  };
}

export async function loadMorningScopeInvariantFacts(): Promise<MorningScopeInvariantFacts> {
  const snapshot = await loadActiveZipScopeSnapshot();
  const pool = getDbPool();
  const zipCodes = snapshot.ok ? [...snapshot.zipCodes] : await listActiveMarketZipCodes();
  const approved = await pool.query<{ zip_code: string }>(
    `
      select zip_code
      from active_markets
      where status = 'active'
        and owner_price_approved
    `,
  );
  const approvedZipCodes = new Set(approved.rows.map((row) => row.zip_code.trim()));
  const touching = await loadCachedTouchingZips(zipCodes);
  const pricedZipCodes = zipCodes[0]
    ? flyerZipClusterMemberSet({
        flyerZipCode: zipCodes[0],
        activeZipCodes: zipCodes,
        touchingByActiveZip: touching.ok
          ? touching.touchingByZip
          : new Map(zipCodes.map((zipCode) => [zipCode, []])),
      })
    : new Set<string>();

  const registry = await listChainRegistry();
  const mergeChains = groceryMergeChainsFromRegistry(registry);
  const registryById = new Map(registry.map((row) => [row.chainId, row]));

  const stores = await pool.query<{
    id: string;
    name: string;
    postal_code: string | null;
    latitude: string | number;
    longitude: string | number;
    source_name: string | null;
    price_rows: number;
    priced_last_day: boolean;
  }>(
    `
      select
        stores.id,
        stores.name,
        stores.postal_code,
        stores.latitude,
        stores.longitude,
        stores.source_name,
        (
          select count(*)::int
          from price_observations
          where price_observations.store_id = stores.id
        ) as price_rows,
        exists (
          select 1
          from price_observations
          where price_observations.store_id = stores.id
            and coalesce(price_observations.last_verified_at, price_observations.observed_at)
              >= now() - interval '1 day'
        ) as priced_last_day
      from stores
    `,
  );

  let outsideActiveZipPricedLastDay = 0;
  let inScopeZeroRowStores = 0;
  let inScopeNoPriceSourceStores = 0;
  const zeroByChain = new Map<string, { displayName: string; count: number }>();
  for (const row of stores.rows) {
    const storeInput = {
      id: row.id,
      postalCode: row.postal_code,
      latitude: row.latitude,
      longitude: row.longitude,
    };
    const decision = decideStoreActiveZipScope(storeInput, snapshot);
    if (!decision.inScope && row.priced_last_day) {
      outsideActiveZipPricedLastDay += 1;
    }
    if (!decision.inScope) {
      continue;
    }
    const zip = resolveStoreActiveZip(storeInput, snapshot) ?? "";
    const waiting =
      zip.length === 5 && !pricedZipCodes.has(zip) && !approvedZipCodes.has(zip);
    if (Number(row.price_rows) !== 0 || waiting) {
      continue;
    }
    const chainId = knownChainForExistingStore(
      {
        id: row.id,
        name: row.name,
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        sourceName: row.source_name,
      },
      mergeChains,
    );
    const chain = chainId ? registryById.get(chainId) : undefined;
    if (chain && chainHasActivePricePath(chain)) {
      inScopeZeroRowStores += 1;
      const current = zeroByChain.get(chain.chainId) ?? {
        displayName: chain.displayName,
        count: 0,
      };
      current.count += 1;
      zeroByChain.set(chain.chainId, current);
      continue;
    }
    inScopeNoPriceSourceStores += 1;
  }
  const missingOutlineZipCodes = await loadMissingActiveZipOutlines();
  const massDropGuardEvents = await loadRecentMassDropGuardEvents();
  return {
    outsideActiveZipPricedLastDay,
    inScopeZeroRowStores,
    inScopeZeroRowByChain: [...zeroByChain.entries()]
      .map(([chainId, entry]) => ({ chainId, ...entry }))
      .sort((left, right) => left.displayName.localeCompare(right.displayName)),
    inScopeNoPriceSourceStores,
    missingOutlineZipCodes,
    massDropGuardEvents,
  };
}
