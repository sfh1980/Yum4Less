import { inferStoreChainFromName } from "@/lib/chain-rollout-policy";
import { getDbPool } from "@/lib/db";
import { boundingBoxForRadiusMiles } from "@/lib/geo-distance";
import { flyerZipClusterMemberSet } from "@/lib/geo/active-zip-clusters";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import {
  locatorStoreForGroceryPlace,
  type GroceryFilePlace,
} from "@/lib/grocery-file-catalog";
import {
  groceryMergeChainsFromRegistry,
  isOsmGroceryCatalogId,
} from "@/lib/grocery-file-same-chain-merge";
import { osmCatalogStoreStays } from "@/lib/osm-catalog-admission";
import { listActiveMarketZipCodes, listIngestMarkets } from "@/lib/active-markets";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  resolveStoreActiveZip,
  zipOutlineContainsPoint,
} from "@/lib/active-zip-scope";
import {
  pickPersistedIngestMiles,
  INGEST_ZCTA_SAFETY_CAP_MILES,
} from "@/lib/market-density";
import { resolveIngestFenceForZip } from "@/lib/market-ingest-fence";
import { readOsmGroceryPlacesNear } from "@/lib/osm-grocery-places";
import {
  MIN_WEEKLY_AD_PROMOTION_CONFIDENCE,
  MIN_WEEKLY_AD_PROMOTION_MATCHES,
} from "@/lib/weekly-ad-ingestion/weekly-ad-coverage";
import {
  buildAreaReadinessZip,
  type AreaReadinessRegistryChain,
  type AreaReadinessStore,
  type AreaReadinessZip,
} from "@/lib/owner/area-readiness";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import {
  isMissingSameAdSchema,
  loadLatestSameAdReport,
} from "@/lib/same-ad/same-ad-repository";

export type AreaReadinessReport = {
  flyerZipCode: string | null;
  areas: AreaReadinessZip[];
  notice?: string;
};

type StorePin = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
};

type PriceGateRow = {
  store_id: string;
  fresh_rows: number;
  confident_ingredients: number;
  avg_confidence: string | null;
};

function registryChain(
  row: Awaited<ReturnType<typeof listChainRegistry>>[number],
): AreaReadinessRegistryChain {
  return {
    chainId: row.chainId,
    displayName: row.displayName,
    weeklyAdEligible: row.weeklyAdEligible,
    shopperRanked: row.shopperRanked,
    officialPricingAdapter: row.officialPricingAdapter,
    sortOrder: row.sortOrder,
  };
}

function chainIdForName(
  name: string,
  registryIds: ReadonlySet<string>,
): string | null {
  const chain = inferStoreChainFromName(name);
  if (chain === "unknown" || !registryIds.has(chain)) {
    return null;
  }
  return chain;
}

/**
 * Read-only readiness for every active ZIP. No retailer, Flipp, or Overpass call.
 * "Same ad as anchor" is filled from the latest saved same-ad check.
 */
export async function loadAreaReadinessReport(): Promise<AreaReadinessReport> {
  const [zipCodes, markets, registryRows] = await Promise.all([
    listActiveMarketZipCodes(),
    listIngestMarkets(),
    listChainRegistry(),
  ]);
  const registry = registryRows.map(registryChain);
  const mergeChains = groceryMergeChainsFromRegistry(registryRows);
  const registryIds = new Set(registry.map((chain) => chain.chainId));
  const rankedIds = new Set(
    registry.filter((chain) => chain.shopperRanked).map((chain) => chain.chainId),
  );
  const marketByZip = new Map(
    markets.filter((market) => market.status === "active").map((market) => [market.zipCode, market]),
  );
  const flyerZipCode = zipCodes[0] ?? null;
  const touching = await loadCachedTouchingZips(zipCodes);
  const touchingByActiveZip = touching.ok
    ? touching.touchingByZip
    : new Map<string, readonly string[]>(zipCodes.map((zipCode) => [zipCode, []]));
  const cluster = flyerZipCode
    ? flyerZipClusterMemberSet({
        flyerZipCode,
        activeZipCodes: zipCodes,
        touchingByActiveZip,
      })
    : new Set<string>();
  const notice = touching.ok
    ? undefined
    : "Touching-ZIP lists could not be read. Each active ZIP was treated as its own cluster.";

  const areas: AreaReadinessZip[] = [];
  for (const zipCode of zipCodes) {
    const market = marketByZip.get(zipCode);
    const fence = await resolveIngestFenceForZip(zipCode);
    const radiusMiles = pickPersistedIngestMiles({
      savedMiles: market?.ingestMiles ?? fence.ingestMiles,
      computedMiles: INGEST_ZCTA_SAFETY_CAP_MILES,
    });
    const center = {
      latitude: market?.latitude ?? 0,
      longitude: market?.longitude ?? 0,
    };
    if (!Number.isFinite(center.latitude) || !Number.isFinite(center.longitude) || !market?.latitude || !market.longitude) {
      areas.push(
        buildAreaReadinessZip({
          zipCode,
          densityClass: market?.densityClass ?? null,
          radiusMiles,
          inFlyerCluster: cluster.has(zipCode),
          pins: [],
          stores: [],
          registry,
        }),
      );
      continue;
    }

    const box = boundingBoxForRadiusMiles(center.latitude, center.longitude, radiusMiles);
    const [grocery, storeResult] = await Promise.all([
      readOsmGroceryPlacesNear({
        latitude: center.latitude,
        longitude: center.longitude,
        radiusMiles,
      }),
      getDbPool().query<{
        id: string;
        name: string;
        latitude: string;
        longitude: string;
        postal_code: string | null;
        source_name: string | null;
        grocery_shop_tag: string | null;
        grocery_place_open: boolean;
      }>(
        `
          select
            stores.id,
            stores.name,
            stores.latitude,
            stores.longitude,
            stores.postal_code,
            stores.source_name,
            places.shop_tag as grocery_shop_tag,
            (places.id is not null) as grocery_place_open
          from stores
          left join osm_grocery_places as places
            on places.id = stores.id
           and places.closed_at is null
          where stores.latitude between $1 and $2
            and stores.longitude between $3 and $4
        `,
        [box.minLatitude, box.maxLatitude, box.minLongitude, box.maxLongitude],
      ),
    ]);

    const scope = await loadActiveZipScopeSnapshot();
    const storesInBox: StorePin[] = [];
    for (const row of storeResult.rows) {
      const latitude = Number(row.latitude);
      const longitude = Number(row.longitude);
      if (
        !decideStoreActiveZipScope(
          {
            id: row.id,
            postalCode: row.postal_code,
            latitude,
            longitude,
          },
          scope,
        ).inScope
      ) {
        continue;
      }
      if (
        resolveStoreActiveZip(
          {
            id: row.id,
            postalCode: row.postal_code,
            latitude: row.latitude,
            longitude: row.longitude,
          },
          scope,
        ) !== zipCode
      ) {
        continue;
      }
      if (
        isOsmGroceryCatalogId(row.id) &&
        !osmCatalogStoreStays({
          id: row.id,
          name: row.name,
          groceryPlaceOpen: row.grocery_place_open === true,
          shopTag: row.grocery_place_open ? row.grocery_shop_tag : null,
        })
      ) {
        continue;
      }
      storesInBox.push({ id: row.id, name: row.name, latitude, longitude });
    }

    const places: GroceryFilePlace[] = [];
    for (const place of grocery.places) {
      if (
        !zipOutlineContainsPoint({
          latitude: place.latitude,
          longitude: place.longitude,
          geometry: fence.geometry,
        })
      ) {
        continue;
      }
      places.push({
        id: place.id,
        name: place.name,
        kind: place.kind,
        city: place.city,
        state: place.state,
        latitude: place.latitude,
        longitude: place.longitude,
        shopTag: "supermarket",
        closed: false,
      });
    }

    const storeIds = storesInBox.map((store) => store.id);
    const priceByStore = new Map<string, PriceGateRow>();
    if (storeIds.length > 0) {
      const prices = await getDbPool().query<PriceGateRow>(
        `
          select
            store_id,
            count(*) filter (
              where in_stock
                and coalesce(last_verified_at, observed_at) >= now() - interval '24 hours'
            )::int as fresh_rows,
            count(distinct ingredient_id) filter (
              where in_stock
                and coalesce(last_verified_at, observed_at) >= now() - interval '24 hours'
                and confidence_score >= $2
            )::int as confident_ingredients,
            avg(confidence_score) filter (
              where in_stock
                and coalesce(last_verified_at, observed_at) >= now() - interval '24 hours'
                and confidence_score is not null
            ) as avg_confidence
          from price_observations
          where store_id = any($1::text[])
          group by store_id
        `,
        [storeIds, MIN_WEEKLY_AD_PROMOTION_CONFIDENCE],
      );
      for (const row of prices.rows) {
        priceByStore.set(row.store_id, row);
      }
    }

    const pins = places.map((place) => {
      const chainId = chainIdForName(place.name, registryIds);
      const sameId = storesInBox.find((store) => store.id === place.id);
      const locator = locatorStoreForGroceryPlace({
        place,
        existingStores: storesInBox.map((store) => ({
          id: store.id,
          name: store.name,
          latitude: store.latitude,
          longitude: store.longitude,
        })),
        chains: mergeChains,
      });
      return {
        id: place.id,
        chainId,
        storeId: sameId?.id ?? locator?.id ?? null,
      };
    });

    const stores: AreaReadinessStore[] = storesInBox.map((store) => {
      const chainId = chainIdForName(store.name, registryIds);
      const price = priceByStore.get(store.id);
      const freshPriceRows = Number(price?.fresh_rows) || 0;
      const confident = Number(price?.confident_ingredients) || 0;
      const average = price?.avg_confidence === null || price?.avg_confidence === undefined
        ? null
        : Number(price.avg_confidence);
      const gatesPassed =
        chainId !== null &&
        rankedIds.has(chainId) &&
        confident >= MIN_WEEKLY_AD_PROMOTION_MATCHES &&
        average !== null &&
        average >= MIN_WEEKLY_AD_PROMOTION_CONFIDENCE;
      return { id: store.id, chainId, freshPriceRows, gatesPassed };
    });

    areas.push(
      buildAreaReadinessZip({
        zipCode,
        densityClass: market.densityClass,
        radiusMiles,
        inFlyerCluster: cluster.has(zipCode),
        pins,
        stores,
        registry,
      }),
    );
  }

  let sameAdNotice: string | undefined;
  try {
    const saved = await loadLatestSameAdReport();
    if (saved) {
      for (const area of areas) {
        const labels = saved.labelsByZip.get(area.zipCode);
        if (!labels) {
          continue;
        }
        const groups = saved.groupsByZip.get(area.zipCode);
        for (const chain of area.chains) {
          const label = labels.get(chain.chainId);
          if (label) {
            chain.sameAdAsAnchor = label;
          }
          const group = groups?.get(chain.chainId);
          if (group) {
            chain.adGroup = group;
          }
        }
      }
    }
  } catch (error) {
    if (!isMissingSameAdSchema(error)) {
      throw error;
    }
    sameAdNotice = "Same-ad results need migration 050.";
  }

  const combinedNotice = [notice, sameAdNotice].filter(Boolean).join(" ");
  return { flyerZipCode, areas, ...(combinedNotice ? { notice: combinedNotice } : {}) };
}
