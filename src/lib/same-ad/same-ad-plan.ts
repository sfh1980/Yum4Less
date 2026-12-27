import { listActiveMarketZipCodes } from "@/lib/active-markets";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  logOutOfScopeStore,
  resolveStoreActiveZip,
  restoreStoresWhoseZipBecameActive,
} from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import {
  groceryMergeChainsFromRegistry,
  knownChainForExistingStore,
} from "@/lib/grocery-file-same-chain-merge";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import { sameAdMode } from "@/lib/same-ad/same-ad-mode";
import {
  loadPriorCheckedStoreIds,
  loadSameAdHistory,
  loadSameAdSettings,
  type SameAdHistoryRow,
} from "@/lib/same-ad/same-ad-repository";
import type { SameAdChain, SameAdStore } from "@/lib/same-ad/same-ad-run";

export async function loadSameAdPlan(input?: { adWeek?: string }): Promise<{
  anchorZip: string | null;
  zipCodes: string[];
  chains: SameAdChain[];
  stores: SameAdStore[];
  touchingByZip: Map<string, readonly string[]>;
  zipState: Map<string, string>;
  overlapSamePercent: number;
  samplePerRun: number;
  pageRetryLimit: number;
  pageRetryBudgetMs: number;
  priorCheckedStoreIds: Set<string>;
  history: SameAdHistoryRow[];
}> {
  const [zipCodes, registry, settings] = await Promise.all([
    listActiveMarketZipCodes(),
    listChainRegistry(),
    loadSameAdSettings(),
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
      where stores.out_of_scope_at is null
      group by stores.id
    `,
  );

  const chainIds = new Set(chains.map((chain) => chain.chainId));
  const scope = await loadActiveZipScopeSnapshot(undefined, {
    job: "same-ad-check",
    persistGuard: true,
  });
  if (scope.ok) {
    await restoreStoresWhoseZipBecameActive(scope);
  }
  const stores: SameAdStore[] = [];
  for (const row of storesResult.rows) {
    const latitude = finiteCoordinate(row.latitude);
    const longitude = finiteCoordinate(row.longitude);
    const storeInput = {
      id: row.id,
      postalCode: row.postal_code,
      latitude: row.latitude,
      longitude: row.longitude,
    };
    const decision = decideStoreActiveZipScope(storeInput, scope);
    if (!decision.inScope) {
      logOutOfScopeStore("same-ad-check", { id: row.id }, decision);
      continue;
    }
    const zipCode = resolveStoreActiveZip(storeInput, scope) ?? "";
    const hasZip = /^\d{5}$/.test(zipCode);
    const hasCoords = latitude !== null && longitude !== null;
    if (!hasZip || !hasCoords) {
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
      zipCode: hasZip ? zipCode : "",
      sourceStoreId: row.source_store_id,
      latitude,
      longitude,
    });
  }

  const touching = await loadCachedTouchingZips(zipCodes);
  const touchingByZip = touching.ok
    ? new Map(touching.touchingByZip)
    : new Map<string, readonly string[]>(zipCodes.map((zipCode) => [zipCode, []]));
  const zipState = await loadZipStates(zipCodes);
  const priorCheckedStoreIds = new Set(
    input?.adWeek ? await loadPriorCheckedStoreIds(input.adWeek) : [],
  );
  const history = input?.adWeek ? await loadSameAdHistory(input.adWeek) : [];

  return {
    anchorZip: zipCodes[0] ?? null,
    zipCodes,
    chains,
    stores,
    touchingByZip,
    zipState,
    overlapSamePercent: settings.overlapSamePercent,
    samplePerRun: settings.samplePerRun,
    pageRetryLimit: settings.pageRetryLimit,
    pageRetryBudgetMs: settings.pageRetryBudgetMs,
    priorCheckedStoreIds,
    history,
  };
}

function finiteCoordinate(value: number | null): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function loadZipStates(zipCodes: readonly string[]): Promise<Map<string, string>> {
  if (zipCodes.length === 0) {
    return new Map();
  }
  const result = await getDbPool().query<{ zip_code: string; state: string }>(
    `
      select trim(zip_code) as zip_code, state
      from zip_geocode_cache
      where trim(zip_code) = any($1::text[])
    `,
    [zipCodes],
  );
  return new Map(
    result.rows
      .filter((row) => row.state?.trim())
      .map((row) => [row.zip_code.trim(), row.state.trim()]),
  );
}
