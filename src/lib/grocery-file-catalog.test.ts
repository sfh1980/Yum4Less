import { describe, expect, it } from "vitest";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import { getDistanceMiles } from "@/lib/geo-distance";
import {
  admitGroceryFilePlace,
  newStoreRowsFromGroceryPlan,
  planGroceryFileCatalogRows,
  type GroceryFilePlace,
} from "@/lib/grocery-file-catalog";
import {
  groceryMergeChainsFromRegistry,
  type GroceryMergeChain,
} from "@/lib/grocery-file-same-chain-merge";
import { buildWeeklyAdIngestStoreCandidates } from "@/lib/ingest/weekly-ad-ingest-store-selection";

const center = { latitude: 35.2, longitude: -80.8 };
const box: GeoJsonGeometry = {
  type: "Polygon",
  coordinates: [
    [
      [-80.9, 35.1],
      [-80.7, 35.1],
      [-80.7, 35.3],
      [-80.9, 35.3],
      [-80.9, 35.1],
    ],
  ],
};
const fence = { ingestMiles: 26, geometry: box };
const halfMileNorth = 35.2 + 0.5 / 69;

const mergeChains: GroceryMergeChain[] = groceryMergeChainsFromRegistry([
  {
    chainId: "kroger",
    primaryStoreIdPrefixes: ["kroger-"],
    nameMatchFragments: ["kroger", "harris teeter"],
    officialPricingAdapter: "kroger-official-api",
    weeklyAdAdapter: "kroger-weekly-ad",
    locationStrategy: "kroger_api",
  },
  {
    chainId: "publix",
    primaryStoreIdPrefixes: ["publix-"],
    nameMatchFragments: ["publix"],
    weeklyAdAdapter: "publix-weekly-ad",
    locationStrategy: "publix_locator",
  },
  {
    chainId: "aldi",
    primaryStoreIdPrefixes: ["aldi-"],
    nameMatchFragments: ["aldi"],
    weeklyAdAdapter: "aldi-weekly-ad",
    locationStrategy: "osm_nearest",
  },
  {
    chainId: "food-lion",
    primaryStoreIdPrefixes: ["food-lion-"],
    nameMatchFragments: ["food lion"],
    weeklyAdAdapter: "food-lion-weekly-ad",
    locationStrategy: "map_catalog_only",
  },
]);

function place(overrides: Partial<GroceryFilePlace> & Pick<GroceryFilePlace, "id" | "name">): GroceryFilePlace {
  return {
    kind: "grocery",
    city: "Charlotte",
    state: "NC",
    latitude: 35.2,
    longitude: -80.8,
    shopTag: "supermarket",
    closed: false,
    ...overrides,
  };
}

describe("grocery file fence admission", () => {
  it("keeps an open supermarket inside the outline and the mile cap", () => {
    expect(
      admitGroceryFilePlace({
        place: place({ id: "osm-node-1", name: "Food Lion" }),
        center,
        fence,
      }),
    ).toBe(true);
  });

  it("drops a bakery, a closed place, a pin outside the outline, and a pin outside the mile cap", () => {
    expect(
      admitGroceryFilePlace({
        place: place({ id: "osm-node-2", name: "Corner Bakery", shopTag: "bakery" }),
        center,
        fence,
      }),
    ).toBe(false);
    expect(
      admitGroceryFilePlace({
        place: place({ id: "osm-node-3", name: "Food Lion", closed: true }),
        center,
        fence,
      }),
    ).toBe(false);
    expect(
      admitGroceryFilePlace({
        place: place({
          id: "osm-node-4",
          name: "Food Lion",
          latitude: 35.5,
          longitude: -80.8,
        }),
        center,
        fence,
      }),
    ).toBe(false);
    expect(
      admitGroceryFilePlace({
        place: place({
          id: "osm-node-5",
          name: "Food Lion",
          latitude: 40,
          longitude: -80.8,
        }),
        center,
        fence: { ingestMiles: 26, geometry: null },
      }),
    ).toBe(false);
  });

  it("merges a grocery-file pin into an existing Kroger or Publix locator pin and still inserts the others", () => {
    const plan = planGroceryFileCatalogRows({
      places: [
        place({ id: "osm-node-10", name: "Kroger" }),
        place({ id: "osm-node-11", name: "Publix", latitude: 35.21, longitude: -80.81 }),
        place({ id: "osm-node-12", name: "Food Lion", latitude: 35.22, longitude: -80.82 }),
        place({ id: "osm-node-13", name: "Corner Bakery", shopTag: "bakery" }),
      ],
      existingStores: [
        {
          id: "kroger-charlotte",
          name: "Kroger",
          latitude: 35.2,
          longitude: -80.8,
          sourceName: "kroger-official-api",
        },
        {
          id: "publix-charlotte",
          name: "Publix",
          latitude: 35.21,
          longitude: -80.81,
          sourceName: "publix-store-locator",
        },
      ],
      center,
      fence,
    });

    expect(plan.merged).toEqual([
      { placeId: "osm-node-10", storeId: "kroger-charlotte" },
      { placeId: "osm-node-11", storeId: "publix-charlotte" },
    ]);
    expect(plan.inserts.map((row) => row.id)).toEqual(["osm-node-12"]);
    expect(plan.updates).toEqual([]);
    expect(newStoreRowsFromGroceryPlan(plan)).toBe(1);
  });

  it("does not treat a distant Kroger row as the same building", () => {
    const plan = planGroceryFileCatalogRows({
      places: [place({ id: "osm-node-20", name: "Kroger" })],
      existingStores: [
        {
          id: "kroger-other",
          name: "Kroger",
          latitude: 35.3,
          longitude: -80.8,
        },
      ],
      center,
      fence,
    });
    expect(plan.merged).toEqual([]);
    expect(plan.inserts.map((row) => row.id)).toEqual(["osm-node-20"]);
  });

  it("merges a Publix grocery-file pin into a shopping-center locator row", () => {
    const plan = planGroceryFileCatalogRows({
      places: [
        place({
          id: "osm-node-1566",
          name: "Publix",
          latitude: 35.2007,
          longitude: -80.8,
        }),
      ],
      existingStores: [
        {
          id: "publix-1566",
          name: "Virginia Center Marketplace",
          latitude: 35.2,
          longitude: -80.8,
          sourceName: "publix-store-locator",
        },
      ],
      center,
      fence,
      chains: mergeChains,
    });
    expect(plan.merged).toEqual([{ placeId: "osm-node-1566", storeId: "publix-1566" }]);
    expect(plan.inserts).toEqual([]);
  });

  it("merges an Aldi grocery-file pin into aldi-23111 from the id, not the title", () => {
    const plan = planGroceryFileCatalogRows({
      places: [place({ id: "osm-node-aldi", name: "Aldi", latitude: 35.2004, longitude: -80.8 })],
      existingStores: [
        {
          id: "aldi-23111",
          name: "Mechanicsville Plaza",
          latitude: 35.2,
          longitude: -80.8,
          sourceName: "aldi-weekly-ad-scrape",
        },
      ],
      center,
      fence,
      chains: mergeChains,
    });
    expect(plan.merged).toEqual([{ placeId: "osm-node-aldi", storeId: "aldi-23111" }]);
    expect(plan.inserts).toEqual([]);
  });

  it("collapses a Food Lion node and building way onto the node", () => {
    const plan = planGroceryFileCatalogRows({
      places: [
        place({ id: "osm-way-760806701", name: "Food Lion", latitude: 35.2002, longitude: -80.8 }),
        place({ id: "osm-node-9175791648", name: "Food Lion" }),
      ],
      existingStores: [],
      center,
      fence,
      chains: mergeChains,
    });
    expect(plan.inserts.map((row) => row.id)).toEqual(["osm-node-9175791648"]);
    expect(plan.merged).toEqual([
      { placeId: "osm-way-760806701", storeId: "osm-node-9175791648" },
    ]);
  });

  it("keeps two Food Lions half a mile apart and never merges Publix into Food Lion", () => {
    expect(getDistanceMiles(35.2, -80.8, halfMileNorth, -80.8)).toBeGreaterThan(0.45);
    expect(getDistanceMiles(35.2, -80.8, halfMileNorth, -80.8)).toBeLessThan(0.55);
    const plan = planGroceryFileCatalogRows({
      places: [
        place({ id: "osm-node-lion-a", name: "Food Lion" }),
        place({ id: "osm-node-lion-b", name: "Food Lion", latitude: halfMileNorth }),
        place({ id: "osm-node-publix", name: "Publix" }),
      ],
      existingStores: [],
      center,
      fence,
      chains: mergeChains,
    });
    expect(plan.merged).toEqual([]);
    expect(plan.inserts.map((row) => row.id).sort()).toEqual([
      "osm-node-lion-a",
      "osm-node-lion-b",
      "osm-node-publix",
    ]);
  });

  it("merges Harris Teeter into the Kroger-family locator row", () => {
    const plan = planGroceryFileCatalogRows({
      places: [place({ id: "osm-node-ht", name: "Harris Teeter" })],
      existingStores: [
        {
          id: "kroger-014",
          name: "Atlee Station",
          latitude: 35.2,
          longitude: -80.8,
          sourceName: "kroger-official-api",
        },
      ],
      center,
      fence,
      chains: mergeChains,
    });
    expect(plan.merged).toEqual([{ placeId: "osm-node-ht", storeId: "kroger-014" }]);
  });

  it("does not price both the locator row and the grocery-file copy", () => {
    const candidates = buildWeeklyAdIngestStoreCandidates(
      [
        {
          id: "publix-1566",
          name: "Virginia Center Marketplace",
          sourceName: "publix-store-locator",
          latitude: 35.2,
          longitude: -80.8,
        },
        {
          id: "osm-node-1566",
          name: "Publix",
          sourceName: "osm-extract",
          latitude: 35.2007,
          longitude: -80.8,
        },
        {
          id: "osm-node-lion-a",
          name: "Food Lion",
          sourceName: "osm-extract",
          latitude: 35.2,
          longitude: -80.8,
        },
        {
          id: "osm-way-lion-a",
          name: "Food Lion",
          sourceName: "osm-extract",
          latitude: 35.2002,
          longitude: -80.8,
        },
        {
          id: "osm-node-lion-b",
          name: "Food Lion",
          sourceName: "osm-extract",
          latitude: halfMileNorth,
          longitude: -80.8,
        },
      ],
      mergeChains,
    );
    expect(candidates.map((store) => store.id).sort()).toEqual([
      "osm-node-lion-a",
      "osm-node-lion-b",
      "publix-1566",
    ]);
  });
});
