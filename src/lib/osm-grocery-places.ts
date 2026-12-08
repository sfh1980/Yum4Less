import { getDbPool } from "@/lib/db";
import { boundingBoxForRadiusMiles, getDistanceMiles } from "@/lib/geo-distance";
import type { CatalogStore, StoreKind } from "@/lib/market-catalog-types";
import { OSM_EXTRACT_SOURCE } from "@/lib/osm-grocery-file";
import { shouldKeepGroceryMapPin } from "@/lib/osm-food-retail-discovery";
import { logServerError } from "@/lib/server-log";

type OsmGroceryPlaceRow = {
  id: string;
  name: string;
  kind: StoreKind;
  city: string;
  state: string;
  latitude: string;
  longitude: string;
  shop_tag: string;
  source_name: string;
  file_timestamp: Date | null;
};

export type OsmGroceryPlaceRead = {
  places: CatalogStore[];
  /** Rows already stored that fail the keep rule. Same ids in `stores` stay off the map. */
  hiddenIds: string[];
  /** False when the table could not be read. Callers must not treat that as an empty file. */
  ok: boolean;
};

/**
 * Open grocery-file pins inside the search radius.
 * A missing table, or a database that is down, returns no pins so store
 * search still uses the saved catalog. Overpass is not called.
 */
export async function readOsmGroceryPlacesNear(input: {
  latitude: number;
  longitude: number;
  radiusMiles: number;
}): Promise<OsmGroceryPlaceRead> {
  try {
    const box = boundingBoxForRadiusMiles(
      input.latitude,
      input.longitude,
      input.radiusMiles,
    );
    const result = await getDbPool().query<OsmGroceryPlaceRow>(
      `
        select id, name, kind, city, state, latitude, longitude, shop_tag, source_name, file_timestamp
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
    );
    const places: CatalogStore[] = [];
    const hiddenIds: string[] = [];
    for (const row of result.rows) {
      const latitude = Number(row.latitude);
      const longitude = Number(row.longitude);
      if (
        getDistanceMiles(input.latitude, input.longitude, latitude, longitude) >
        input.radiusMiles
      ) {
        continue;
      }
      if (!shouldKeepGroceryMapPin({ shopTag: row.shop_tag, name: row.name })) {
        hiddenIds.push(row.id);
        continue;
      }
      places.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        city: row.city,
        state: row.state,
        latitude,
        longitude,
        sourceName: row.source_name,
        sourceStoreId: row.id,
      });
    }
    return { places, hiddenIds, ok: true };
  } catch (error) {
    logServerError("osm-grocery-places.search", error);
    return { places: [], hiddenIds: [], ok: false };
  }
}

export async function loadOsmGroceryPlacesNear(input: {
  latitude: number;
  longitude: number;
  radiusMiles: number;
}): Promise<CatalogStore[]> {
  const read = await readOsmGroceryPlacesNear(input);
  return read.places;
}

export function mergeOsmGroceryPlaces(
  stores: CatalogStore[],
  places: CatalogStore[],
): CatalogStore[] {
  if (places.length === 0) {
    return stores;
  }
  const seen = new Set(stores.map((store) => store.id));
  const merged = [...stores];
  for (const place of places) {
    if (seen.has(place.id)) {
      continue;
    }
    merged.push(place);
    seen.add(place.id);
  }
  return merged;
}
