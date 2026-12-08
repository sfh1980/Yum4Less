import { inferStoreChainFromCatalog, inferStoreChainFromName } from "@/lib/chain-rollout-policy";
import { getDistanceMiles } from "@/lib/geo-distance";

/**
 * Same-chain grocery-file merge radius.
 *
 * A locator pin is usually the entrance or the address point. A grocery-file
 * way is the building centroid, and a node can sit on the building outline.
 * Those two points for one store are often farther apart than the 0.05 mi
 * catalog-twin radius, and still well under the gap between two real stores.
 * 0.25 mi covers that building offset. A pair 0.5 mi apart stays two stores.
 * Two different chains are never merged, at any distance.
 */
export const GROCERY_FILE_SAME_CHAIN_MERGE_MILES = 0.25;

export type GroceryMergeChain = {
  chainId: string;
  idPrefixes: readonly string[];
  nameFragments: readonly string[];
  creatorSourceNames: readonly string[];
};

export type GroceryMergeRegistryRow = {
  chainId: string;
  primaryStoreIdPrefixes?: readonly string[] | null;
  nameMatchFragments?: readonly string[] | null;
  officialPricingAdapter?: string | null;
  weeklyAdAdapter?: string | null;
  locationStrategy?: string | null;
};

export type GroceryMergeStore = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  sourceName?: string | null;
  identitySourceNames?: readonly string[] | null;
  createdAtMs?: number | null;
};

/**
 * Chains that already have an adapter or a locator-created row.
 * The registry rows decide the set. A map-only chain with no adapter is left out.
 */
export function groceryMergeChainsFromRegistry(
  rows: readonly GroceryMergeRegistryRow[],
): GroceryMergeChain[] {
  const chains: GroceryMergeChain[] = [];
  for (const row of rows) {
    const chainId = row.chainId.trim();
    if (!chainId) {
      continue;
    }
    const official = row.officialPricingAdapter?.trim() ?? "";
    const weekly = row.weeklyAdAdapter?.trim() ?? "";
    const strategy = row.locationStrategy?.trim() ?? "";
    const hasAdapterOrLocator = Boolean(
      official || weekly || (strategy && strategy !== "map_catalog_only"),
    );
    if (!hasAdapterOrLocator) {
      continue;
    }
    const creatorSourceNames = new Set<string>();
    if (official) {
      creatorSourceNames.add(official);
    }
    if (weekly) {
      creatorSourceNames.add(weekly);
      creatorSourceNames.add(`${chainId}-weekly-ad-scrape`);
    }
    if (strategy.includes("locator") || strategy.endsWith("_api") || strategy === "osm_nearest") {
      creatorSourceNames.add(`${chainId}-store-locator`);
    }
    chains.push({
      chainId,
      idPrefixes: (row.primaryStoreIdPrefixes ?? []).filter((prefix) => prefix.trim()),
      nameFragments: (row.nameMatchFragments ?? []).filter((fragment) => fragment.trim()),
      creatorSourceNames: [...creatorSourceNames],
    });
  }
  return chains;
}

export function isOsmGroceryCatalogId(storeId: string): boolean {
  return /^osm-(node|way)-/.test(storeId);
}

export function isOsmNodeId(storeId: string): boolean {
  return storeId.startsWith("osm-node-");
}

function longestPrefixChain(
  storeId: string,
  chains: readonly GroceryMergeChain[],
): string | null {
  let best: { chainId: string; length: number } | null = null;
  for (const chain of chains) {
    for (const prefix of chain.idPrefixes) {
      if (storeId.startsWith(prefix) && (!best || prefix.length > best.length)) {
        best = { chainId: chain.chainId, length: prefix.length };
      }
    }
  }
  return best?.chainId ?? null;
}

function chainForCreatorSource(
  sourceName: string | null | undefined,
  chains: readonly GroceryMergeChain[],
): string | null {
  const source = sourceName?.trim();
  if (!source) {
    return null;
  }
  return chains.find((chain) => chain.creatorSourceNames.includes(source))?.chainId ?? null;
}

/** Name fragments from the registry. Used for a grocery-file name, not a locator title. */
export function chainForGroceryPlaceName(
  name: string,
  chains: readonly GroceryMergeChain[] | undefined,
): string | null {
  if (!chains || chains.length === 0) {
    const inferred = inferStoreChainFromName(name);
    return inferred === "unknown" ? null : inferred;
  }
  const normalized = name.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  let best: { chainId: string; length: number } | null = null;
  for (const chain of chains) {
    for (const fragment of chain.nameFragments) {
      const needle = fragment.trim().toLowerCase();
      if (needle.length < 3 || !normalized.includes(needle)) {
        continue;
      }
      if (!best || needle.length > best.length) {
        best = { chainId: chain.chainId, length: needle.length };
      }
    }
  }
  return best?.chainId ?? null;
}

/**
 * Chain we already know for a saved row.
 * Id prefix, source name, identity source, or the creating adapter win.
 * A shopping-center title is not a chain. A grocery-file row still uses its
 * own name, because that name is the chain the file recorded.
 */
export function knownChainForExistingStore(
  store: GroceryMergeStore,
  chains: readonly GroceryMergeChain[] | undefined,
): string | null {
  if (!chains || chains.length === 0) {
    const inferred = inferStoreChainFromCatalog({
      id: store.id,
      name: store.name,
      sourceName: store.sourceName,
    });
    return inferred === "unknown" ? null : inferred;
  }

  const fromPrefix = longestPrefixChain(store.id, chains);
  if (fromPrefix) {
    return fromPrefix;
  }
  const fromSource = chainForCreatorSource(store.sourceName, chains);
  if (fromSource) {
    return fromSource;
  }
  for (const source of store.identitySourceNames ?? []) {
    const fromIdentity = chainForCreatorSource(source, chains);
    if (fromIdentity) {
      return fromIdentity;
    }
  }
  if (isOsmGroceryCatalogId(store.id)) {
    return chainForGroceryPlaceName(store.name, chains);
  }
  return null;
}

export function sameChainWithinGroceryMergeRadius(
  left: Pick<GroceryMergeStore, "latitude" | "longitude">,
  right: Pick<GroceryMergeStore, "latitude" | "longitude">,
): boolean {
  if (
    !Number.isFinite(left.latitude) ||
    !Number.isFinite(left.longitude) ||
    !Number.isFinite(right.latitude) ||
    !Number.isFinite(right.longitude)
  ) {
    return false;
  }
  return (
    getDistanceMiles(left.latitude, left.longitude, right.latitude, right.longitude) <=
    GROCERY_FILE_SAME_CHAIN_MERGE_MILES
  );
}

function keeperAcceptsGroceryPlace(keeperId: string, placeId: string): boolean {
  if (!isOsmGroceryCatalogId(placeId)) {
    return false;
  }
  if (!isOsmGroceryCatalogId(keeperId)) {
    return true;
  }
  if (isOsmNodeId(placeId) && keeperId.startsWith("osm-way-")) {
    return false;
  }
  return true;
}

function preferredKeeperIndex(
  stores: readonly GroceryMergeStore[],
  indexes: readonly number[],
): number {
  return indexes.reduce((best, index) => {
    const left = stores[best]!;
    const right = stores[index]!;
    const leftOsm = isOsmGroceryCatalogId(left.id);
    const rightOsm = isOsmGroceryCatalogId(right.id);
    if (leftOsm !== rightOsm) {
      return leftOsm ? index : best;
    }
    if (leftOsm && rightOsm && isOsmNodeId(left.id) !== isOsmNodeId(right.id)) {
      return isOsmNodeId(right.id) ? index : best;
    }
    const leftCreated = left.createdAtMs ?? Number.POSITIVE_INFINITY;
    const rightCreated = right.createdAtMs ?? Number.POSITIVE_INFINITY;
    if (leftCreated !== rightCreated) {
      return rightCreated < leftCreated ? index : best;
    }
    return right.id < left.id ? index : best;
  });
}

export type GroceryFileDuplicatePair = {
  keepId: string;
  dropId: string;
  chainId: string;
  distanceMiles: number;
  keepName: string;
  dropName: string;
};

/**
 * The saved row a grocery-file place should join, if one is already kept.
 * A node does not join a way. A way joins a node or a locator row.
 */
export function matchGroceryPlaceToKeeper(
  place: GroceryMergeStore,
  keepers: readonly GroceryMergeStore[],
  chains: readonly GroceryMergeChain[] | undefined,
): GroceryMergeStore | null {
  const chainId = chainForGroceryPlaceName(place.name, chains);
  if (!chainId) {
    return null;
  }
  const candidates = keepers.filter((keeper) => {
    if (keeper.id === place.id) {
      return false;
    }
    if (knownChainForExistingStore(keeper, chains) !== chainId) {
      return false;
    }
    if (!keeperAcceptsGroceryPlace(keeper.id, place.id)) {
      return false;
    }
    return sameChainWithinGroceryMergeRadius(place, keeper);
  });
  if (candidates.length === 0) {
    return null;
  }
  const index = preferredKeeperIndex(candidates, candidates.map((_, index) => index));
  return candidates[index] ?? null;
}

/**
 * Existing rows that are the same chain and the same building.
 * One side is a grocery-file id. The keeper is the locator or adapter row,
 * otherwise the node, otherwise the older row.
 */
export function findGroceryFileDuplicatePairs(
  stores: readonly GroceryMergeStore[],
  chains: readonly GroceryMergeChain[] | undefined,
): GroceryFileDuplicatePair[] {
  const tagged = stores.map((store) => ({
    store,
    chainId: knownChainForExistingStore(store, chains),
  }));
  const dropped = new Set<string>();
  const pairs: GroceryFileDuplicatePair[] = [];

  for (let index = 0; index < tagged.length; index += 1) {
    const current = tagged[index]!;
    if (!current.chainId || dropped.has(current.store.id) || !isOsmGroceryCatalogId(current.store.id)) {
      continue;
    }
    const candidates: number[] = [];
    for (let other = 0; other < tagged.length; other += 1) {
      if (other === index) {
        continue;
      }
      const candidate = tagged[other]!;
      if (candidate.chainId !== current.chainId || dropped.has(candidate.store.id)) {
        continue;
      }
      if (!keeperAcceptsGroceryPlace(candidate.store.id, current.store.id)) {
        continue;
      }
      if (!sameChainWithinGroceryMergeRadius(current.store, candidate.store)) {
        continue;
      }
      candidates.push(other);
    }
    if (candidates.length === 0) {
      continue;
    }
    const keeperIndex = preferredKeeperIndex(
      tagged.map((row) => row.store),
      candidates,
    );
    const keeper = tagged[keeperIndex]!.store;
    dropped.add(current.store.id);
    pairs.push({
      keepId: keeper.id,
      dropId: current.store.id,
      chainId: current.chainId,
      distanceMiles: getDistanceMiles(
        current.store.latitude,
        current.store.longitude,
        keeper.latitude,
        keeper.longitude,
      ),
      keepName: keeper.name,
      dropName: current.store.name,
    });
  }

  const byDrop = new Map(pairs.map((pair) => [pair.dropId, pair]));
  const byId = new Map(stores.map((store) => [store.id, store]));
  const resolved = pairs.map((pair) => {
    let keepId = pair.keepId;
    const seen = new Set<string>([pair.dropId]);
    while (byDrop.has(keepId) && !seen.has(keepId)) {
      seen.add(keepId);
      keepId = byDrop.get(keepId)!.keepId;
    }
    if (keepId === pair.keepId) {
      return pair;
    }
    const keeper = byId.get(keepId);
    const drop = byId.get(pair.dropId);
    return {
      ...pair,
      keepId,
      keepName: keeper?.name ?? pair.keepName,
      distanceMiles:
        keeper && drop
          ? getDistanceMiles(drop.latitude, drop.longitude, keeper.latitude, keeper.longitude)
          : pair.distanceMiles,
    };
  });

  return resolved.sort((left, right) => left.dropId.localeCompare(right.dropId));
}

/**
 * Drop grocery-file duplicates from a pricing or map list.
 * The locator or adapter row stays. Two grocery-file rows collapse to the node.
 */
export function collapseGroceryFileDuplicateStores<T extends GroceryMergeStore>(
  stores: readonly T[],
  chains: readonly GroceryMergeChain[] | undefined,
): T[] {
  const pairs = findGroceryFileDuplicatePairs(stores, chains);
  if (pairs.length === 0) {
    return [...stores];
  }
  const dropped = new Set(pairs.map((pair) => pair.dropId));
  return stores.filter((store) => !dropped.has(store.id));
}
