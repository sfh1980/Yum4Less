import { inferStoreChainFromName } from "@/lib/chain-rollout-policy";
import { resolveCollocatedMergeRadiusMiles } from "@/lib/catalog-store-colocated-identity";
import { getDbPool } from "@/lib/db";
import { boundingBoxForRadiusMiles, getDistanceMiles } from "@/lib/geo-distance";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import { GROCERY_FILE_STORE_SOURCE_MESSAGE } from "@/lib/grocery-file-store-source";
import { storePassesIngestFence } from "@/lib/market-ingest-fence";
import type { StoreKind } from "@/lib/market-catalog-types";
import { OSM_EXTRACT_SOURCE } from "@/lib/osm-grocery-file";
import {
  shouldKeepGroceryMapPin,
  type OsmDiscoveredFoodRetailStore,
} from "@/lib/osm-food-retail-discovery";

const LOCATOR_MERGE_CHAINS = new Set(["kroger", "publix"]);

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
};

export type GroceryFileExistingStore = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  sourceName?: string | null;
};

export type GroceryFileCatalogPlan = {
  inserts: GroceryFilePlace[];
  updates: GroceryFilePlace[];
  merged: Array<{ placeId: string; storeId: string }>;
};

/**
 * Open grocery-file places that sit inside the ZIP outline and the mile cap.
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
  return storePassesIngestFence({
    latitude: input.place.latitude,
    longitude: input.place.longitude,
    center: input.center,
    fence: input.fence,
  });
}

function isOsmPlaceId(storeId: string): boolean {
  return storeId.startsWith("osm-");
}

/**
 * A Kroger or Publix locator row for the same building. Another grocery-file
 * id is not a locator pin, so two grocery-file rows are not collapsed here.
 */
export function locatorStoreForGroceryPlace(input: {
  place: GroceryFilePlace;
  existingStores: readonly GroceryFileExistingStore[];
}): GroceryFileExistingStore | null {
  const chain = inferStoreChainFromName(input.place.name);
  if (!LOCATOR_MERGE_CHAINS.has(chain)) {
    return null;
  }
  const radius = resolveCollocatedMergeRadiusMiles(chain);
  let match: GroceryFileExistingStore | null = null;
  for (const store of input.existingStores) {
    if (store.id === input.place.id || isOsmPlaceId(store.id)) {
      continue;
    }
    if (inferStoreChainFromName(store.name) !== chain) {
      continue;
    }
    if (
      !Number.isFinite(store.latitude) ||
      !Number.isFinite(store.longitude) ||
      getDistanceMiles(
        input.place.latitude,
        input.place.longitude,
        store.latitude,
        store.longitude,
      ) > radius
    ) {
      continue;
    }
    match = store;
    break;
  }
  return match;
}

export function planGroceryFileCatalogRows(input: {
  places: readonly GroceryFilePlace[];
  existingStores: readonly GroceryFileExistingStore[];
  center: { latitude: number; longitude: number };
  fence: { ingestMiles: number; geometry: GeoJsonGeometry | null };
}): GroceryFileCatalogPlan {
  const existingIds = new Set(input.existingStores.map((store) => store.id));
  const inserts: GroceryFilePlace[] = [];
  const updates: GroceryFilePlace[] = [];
  const merged: GroceryFileCatalogPlan["merged"] = [];

  for (const place of input.places) {
    if (
      !admitGroceryFilePlace({
        place,
        center: input.center,
        fence: input.fence,
      })
    ) {
      continue;
    }
    const locator = locatorStoreForGroceryPlace({
      place,
      existingStores: input.existingStores,
    });
    if (locator) {
      merged.push({ placeId: place.id, storeId: locator.id });
      continue;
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
 * or a retailer. A Kroger or Publix locator pin for the same building stays
 * the one row.
 */
export async function fillActiveZipFromGroceryFile(input: {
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
  const [placeResult, storeResult] = await Promise.all([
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
    }>(
      `
        select id, name, latitude, longitude, source_name
        from stores
        where latitude between $1 and $2
          and longitude between $3 and $4
      `,
      [box.minLatitude, box.maxLatitude, box.minLongitude, box.maxLongitude],
    ),
  ]);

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
  }));
  const existingStores: GroceryFileExistingStore[] = storeResult.rows.map((row) => ({
    id: row.id,
    name: row.name,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    sourceName: row.source_name,
  }));
  const plan = planGroceryFileCatalogRows({
    places,
    existingStores,
    center: input.center,
    fence: input.fence,
  });
  const writes = [...plan.inserts, ...plan.updates];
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
    message: `${GROCERY_FILE_STORE_SOURCE_MESSAGE} ${admitted.length} grocery-file pin(s) inside the fence; ${plan.inserts.length} new stores row(s); ${plan.merged.length} matched an existing locator pin.`,
    discovered: writes.map(groceryPlaceToDiscovered),
  };
}
