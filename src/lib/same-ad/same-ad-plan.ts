import { listActiveMarketZipCodes } from "@/lib/active-markets";
import { getDbPool } from "@/lib/db";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import {
  groceryMergeChainsFromRegistry,
  knownChainForExistingStore,
} from "@/lib/grocery-file-same-chain-merge";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import { sameAdMode } from "@/lib/same-ad/same-ad-mode";
import type { SameAdChain, SameAdStore } from "@/lib/same-ad/same-ad-run";

export async function loadSameAdPlan(): Promise<{
  anchorZip: string | null;
  zipCodes: string[];
  chains: SameAdChain[];
  stores: SameAdStore[];
  touchingByZip: Map<string, readonly string[]>;
}> {
  const [zipCodes, registry] = await Promise.all([
    listActiveMarketZipCodes(),
    listChainRegistry(),
  ]);
  const mergeChains = groceryMergeChainsFromRegistry(registry);
  const chains: SameAdChain[] = registry
    .map((row) => ({
      chainId: row.chainId,
      displayName: row.displayName,
      mode: sameAdMode(row),
      shopperRanked: row.shopperRanked,
      flippMerchantName: row.flippMerchantName,
      weeklyAdAdapter: row.weeklyAdAdapter,
    }))
    .filter((chain) => chain.mode !== "none");

  const storesResult = await getDbPool().query<{
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    source_name: string | null;
    source_store_id: string | null;
    postal_code: string | null;
    identity_sources: string[] | null;
  }>(
    `
      select
        stores.id,
        stores.name,
        stores.latitude,
        stores.longitude,
        stores.source_name,
        stores.source_store_id,
        stores.postal_code,
        coalesce(array_agg(distinct aliases.source_system) filter (
          where aliases.source_system is not null
        ), '{}') as identity_sources
      from stores
      left join store_identity_aliases as aliases on aliases.store_id = stores.id
      group by stores.id
    `,
  );

  const chainIds = new Set(chains.map((chain) => chain.chainId));
  const stores: SameAdStore[] = [];
  for (const row of storesResult.rows) {
    const zipCode = row.postal_code?.trim() ?? "";
    if (!/^\d{5}$/.test(zipCode)) {
      continue;
    }
    const chainId = knownChainForExistingStore(
      {
        id: row.id,
        name: row.name,
        latitude: row.latitude,
        longitude: row.longitude,
        sourceName: row.source_name,
        identitySourceNames: row.identity_sources ?? [],
      },
      mergeChains,
    );
    if (!chainId || !chainIds.has(chainId)) {
      continue;
    }
    stores.push({
      id: row.id,
      chainId,
      zipCode,
      sourceStoreId: row.source_store_id,
    });
  }

  const touching = await loadCachedTouchingZips(zipCodes);
  const touchingByZip = touching.ok
    ? new Map(touching.touchingByZip)
    : new Map<string, readonly string[]>(zipCodes.map((zipCode) => [zipCode, []]));

  return {
    anchorZip: zipCodes[0] ?? null,
    zipCodes,
    chains,
    stores,
    touchingByZip,
  };
}
