import { getDbPool } from "@/lib/db";
import { boundingBoxForRadiusMiles } from "@/lib/geo-distance";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import { GROCERY_FILE_STORE_SOURCE_MESSAGE } from "@/lib/grocery-file-store-source";
import {
  chainForGroceryPlaceName,
  groceryMergeChainsFromRegistry,
  isOsmNodeId,
  knownChainForExistingStore,
  matchGroceryPlaceToKeeper,
  type GroceryMergeChain,
  type GroceryMergeStore,
} from "@/lib/grocery-file-same-chain-merge";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  logOutOfScopeStore,
  logOutOfScopeSummary,
  zipOutlineContainsPoint,
} from "@/lib/active-zip-scope";
import type { StoreKind } from "@/lib/market-catalog-types";
import { OSM_EXTRACT_SOURCE } from "@/lib/osm-grocery-file";
import {
  shouldKeepGroceryMapPin,
  type OsmDiscoveredFoodRetailStore,
} from "@/lib/osm-food-retail-discovery";

export type GroceryFilePlace = {
  id: string;
  name: string;
  kind: StoreKind;
  city: string;
  state: string;
  latitude: number;
  longitude: number;
  shopTag: string;
  closed: boolean;
  postalCode?: string;
};

export type GroceryFileExistingStore = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  sourceName?: string | null;
  identitySourceNames?: readonly string[] | null;
  createdAtMs?: number | null;
};

export type GroceryFileCatalogPlan = {
  inserts: GroceryFilePlace[];
  updates: GroceryFilePlace[];
  merged: Array<{ placeId: string; storeId: string }>;
};

/**
 * Open grocery-file places that sit inside the ZIP outline.
 * Missing outline is a failed ZIP lookup, so the place stays out.
 * The keep rule is the shared grocery rule (bakeries and other single-category
 * shops stay out). Overpass is not involved.
 */
export function admitGroceryFilePlace(input: {
  place: GroceryFilePlace;
  center: { latitude: number; longitude: number };
  fence: { ingestMiles: number; geometry: GeoJsonGeometry | null };
}): boolean {
  if (input.place.closed) {
    return false;
  }
  if (!shouldKeepGroceryMapPin({ shopTag: input.place.shopTag, name: input.place.name })) {
    return false;
  }
  return zipOutlineContainsPoint({
    latitude: input.place.latitude,
    longitude: input.place.longitude,
    geometry: input.fence.geometry,
  });
}

function placeToMergeStore(place: GroceryFilePlace): GroceryMergeStore {
  return {
    id: place.id,
    name: place.name,
    latitude: place.latitude,
    longitude: place.longitude,
    sourceName: OSM_EXTRACT_SOURCE,
  };
}

function sortPlacesForMerge(places: readonly GroceryFilePlace[]): GroceryFilePlace[] {
  return [...places].sort((left, right) => {
    const leftNode = isOsmNodeId(left.id) ? 0 : 1;
    const rightNode = isOsmNodeId(right.id) ? 0 : 1;
    if (leftNode !== rightNode) {
      return leftNode - rightNode;
    }
    return left.id.localeCompare(right.id);
  });
}

/**
 * The saved row this grocery-file place should join.
 * The existing row's chain comes from its id, source, identity, or adapter.
 * Its display name is not the chain. Two grocery-file rows of the same chain
 * within the building radius join too, and the node is kept.
 */
export function locatorStoreForGroceryPlace(input: {
  place: GroceryFilePlace;
  existingStores: readonly GroceryFileExistingStore[];
  chains?: readonly GroceryMergeChain[];
}): GroceryFileExistingStore | null {
  const keeper = matchGroceryPlaceToKeeper(
    placeToMergeStore(input.place),
    input.existingStores,
    input.chains,
  );
  if (!keeper) {
    return null;
  }
  return input.existingStores.find((store) => store.id === keeper.id) ?? null;
}

export function planGroceryFileCatalogRows(input: {
  places: readonly GroceryFilePlace[];
  existingStores: readonly GroceryFileExistingStore[];
  center: { latitude: number; longitude: number };
  fence: { ingestMiles: number; geometry: GeoJsonGeometry | null };
  chains?: readonly GroceryMergeChain[];
}): GroceryFileCatalogPlan {
  const existingIds = new Set(input.existingStores.map((store) => store.id));
  const inserts: GroceryFilePlace[] = [];
  const updates: GroceryFilePlace[] = [];
  const merged: GroceryFileCatalogPlan["merged"] = [];
  const keepers: GroceryMergeStore[] = input.existingStores.filter(
    (store) => knownChainForExistingStore(store, input.chains) !== null,
  );

  const admitted = sortPlacesForMerge(input.places).filter((place) =>
    admitGroceryFilePlace({
      place,
      center: input.center,
      fence: input.fence,
    }),
  );

  for (const place of admitted) {
    const keeper = matchGroceryPlaceToKeeper(placeToMergeStore(place), keepers, input.chains);
    if (keeper) {
      merged.push({ placeId: place.id, storeId: keeper.id });
      continue;
    }
    if (chainForGroceryPlaceName(place.name, input.chains)) {
      keepers.push(placeToMergeStore(place));
    }
    if (existingIds.has(place.id)) {
      updates.push(place);
    } else {
      inserts.push(place);
    }
  }

  return { inserts, updates, merged };
}

/** New `stores` rows the night would add. Merges into an existing locator pin do not count. */
export function newStoreRowsFromGroceryPlan(plan: GroceryFileCatalogPlan): number {
  return plan.inserts.length;
}

export function groceryPlaceToDiscovered(
  place: GroceryFilePlace,
): OsmDiscoveredFoodRetailStore {
  const parsed = /^osm-(node|way)-(\d+)$/.exec(place.id);
  return {
    osmType: parsed?.[1] === "way" ? "way" : "node",
    osmId: parsed ? Number(parsed[2]) : 0,
    name: place.name,
    kind: place.kind === "specialty" || place.kind === "dollar-market" || place.kind === "big-box"
      ? place.kind
      : "grocery",
    city: place.city,
    state: place.state,
    latitude: place.latitude,
    longitude: place.longitude,
    shopTag: place.shopTag,
  };
}

type GroceryPlaceRow = {
  id: string;
  name: string;
  kind: StoreKind;
  city: string;
  state: string;
  latitude: string;
  longitude: string;
  shop_tag: string;
};

/**
 * Upsert open grocery-file pins inside the fence. Does not call Overpass
 * or a retailer. A locator or adapter row for the same chain and building
 * stays the one row. Two grocery-file rows for that building collapse to the node.
 */
export async function fillActiveZipFromGroceryFile(input: {
  zipCode: string;
  center: { latitude: number; longitude: number };
  fence: { ingestMiles: number; geometry: GeoJsonGeometry | null };
}): Promise<{
  upserted: number;
  inserted: number;
  merged: number;
  considered: number;
  message: string;
  discovered: OsmDiscoveredFoodRetailStore[];
}> {
  const box = boundingBoxForRadiusMiles(
    input.center.latitude,
    input.center.longitude,
    input.fence.ingestMiles,
  );
  const pool = getDbPool();
  const { listChainRegistry } = await import("@/lib/owner/store-coverage-repository");
  const [placeResult, storeResult, registry] = await Promise.all([
    pool.query<GroceryPlaceRow>(
      `
        select id, name, kind, city, state, latitude, longitude, shop_tag
        from osm_grocery_places
        where closed_at is null
          and source_name = $5
          and latitude between $1 and $2
          and longitude between $3 and $4
      `,
      [
        box.minLatitude,
        box.maxLatitude,
        box.minLongitude,
        box.maxLongitude,
        OSM_EXTRACT_SOURCE,
      ],
    ),
    pool.query<{
      id: string;
      name: string;
      latitude: string;
      longitude: string;
      source_name: string | null;
      created_at: Date | null;
      identity_sources: string[] | null;
    }>(
      `
        select
          stores.id,
          stores.name,
          stores.latitude,
          stores.longitude,
          stores.source_name,
          stores.created_at,
          coalesce(array_agg(distinct aliases.source_system) filter (
            where aliases.source_system is not null
          ), '{}') as identity_sources
        from stores
        left join store_identity_aliases as aliases
          on aliases.store_id = stores.id
        where stores.latitude between $1 and $2
          and stores.longitude between $3 and $4
        group by stores.id
      `,
      [box.minLatitude, box.maxLatitude, box.minLongitude, box.maxLongitude],
    ),
    listChainRegistry(),
  ]);
  const chains = groceryMergeChainsFromRegistry(registry);

  const scope = await loadActiveZipScopeSnapshot(undefined, {
    job: "grocery-file",
    persistGuard: true,
  });
  const places: GroceryFilePlace[] = placeResult.rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    city: row.city,
    state: row.state,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    shopTag: row.shop_tag,
    closed: false,
    postalCode: input.zipCode,
  }));
  const existingStores: GroceryFileExistingStore[] = storeResult.rows.map((row) => ({
    id: row.id,
    name: row.name,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    sourceName: row.source_name,
    identitySourceNames: row.identity_sources ?? [],
    createdAtMs: row.created_at ? row.created_at.getTime() : null,
  }));
  const plan = planGroceryFileCatalogRows({
    places,
    existingStores,
    center: input.center,
    fence: input.fence,
    chains,
  });
  const dropped: Array<ReturnType<typeof decideStoreActiveZipScope>> = [];
  const writes = [...plan.inserts, ...plan.updates].filter((place) => {
    const decision = decideStoreActiveZipScope(
      {
        id: place.id,
        postalCode: place.postalCode,
        latitude: place.latitude,
        longitude: place.longitude,
      },
      scope,
    );
    if (!decision.inScope) {
      dropped.push(decision);
      logOutOfScopeStore("grocery-file", { id: place.id }, decision);
      return false;
    }
    return true;
  });
  logOutOfScopeSummary("grocery-file", dropped);
  const { upsertCatalogStores } = await import("@/lib/store-catalog-sync");
  const upserted = await upsertCatalogStores(
    writes.map((place) => ({
      id: place.id,
      name: place.name,
      kind: place.kind,
      city: place.city,
      state: place.state,
      latitude: place.latitude,
      longitude: place.longitude,
      sourceName: OSM_EXTRACT_SOURCE,
      sourceStoreId: place.id,
      postalCode: place.postalCode,
    })),
    { preserveRankedSources: true },
  );

  const admitted = places.filter((place) =>
    admitGroceryFilePlace({ place, center: input.center, fence: input.fence }),
  );

  return {
    upserted,
    inserted: plan.inserts.length,
    merged: plan.merged.length,
    considered: admitted.length,
    message: `${GROCERY_FILE_STORE_SOURCE_MESSAGE} ${admitted.length} grocery-file pin(s) inside the fence; ${plan.inserts.length} new stores row(s); ${plan.merged.length} matched a store already kept for that chain.`,
    discovered: writes.map(groceryPlaceToDiscovered),
  };
}
