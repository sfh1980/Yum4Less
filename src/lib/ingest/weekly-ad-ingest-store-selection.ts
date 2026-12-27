import { getProviderRolloutForCatalogStore } from "@/lib/provider-rollout";
import type { CatalogStore } from "@/lib/market-catalog-types";
import {
  collapseGroceryFileDuplicateStores,
  type GroceryMergeChain,
} from "@/lib/grocery-file-same-chain-merge";
import {
  isWeeklyAdChain,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-service";
import type { WeeklyAdChain } from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";

export type WeeklyAdIngestStoreCandidate = {
  id: string;
  name: string;
  chain: WeeklyAdChain;
  latitude: number;
  longitude: number;
  postalCode?: string;
};

/**
 * Resolves weekly-ad ingest candidates from catalog rows using source_name and
 * id conventions before display names (locator-backed Publix stores, etc.).
 */
export function buildWeeklyAdIngestStoreCandidates(
  stores: Pick<
    CatalogStore,
    "id" | "name" | "latitude" | "longitude" | "sourceName" | "postalCode"
  >[],
  chains?: readonly GroceryMergeChain[],
): WeeklyAdIngestStoreCandidate[] {
  const uniqueStores = collapseGroceryFileDuplicateStores(stores, chains);
  const candidates: WeeklyAdIngestStoreCandidate[] = [];
  for (const store of uniqueStores) {
    const rollout = getProviderRolloutForCatalogStore(store);
    if (!isWeeklyAdChain(rollout.chain)) {
      continue;
    }
    candidates.push({
      id: store.id,
      name: store.name,
      chain: rollout.chain,
      latitude: store.latitude,
      longitude: store.longitude,
      postalCode: store.postalCode,
    });
  }
  return candidates;
}
