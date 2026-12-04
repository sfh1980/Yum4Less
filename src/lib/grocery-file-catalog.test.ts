import { describe, expect, it } from "vitest";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import {
  admitGroceryFilePlace,
  newStoreRowsFromGroceryPlan,
  planGroceryFileCatalogRows,
  type GroceryFilePlace,
} from "@/lib/grocery-file-catalog";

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
});
