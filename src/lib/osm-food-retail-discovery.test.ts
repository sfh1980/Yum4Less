import { describe, expect, it, vi } from "vitest";
import {
  buildOsmCatalogStoreId,
  discoverFoodRetailStoresNearLocation,
  GROCERY_OSM_SHOP_TAG_ALLOWLIST,
  isAllowedGroceryOsmShopTag,
  isOsmOverpassDisabled,
  OSM_OVERPASS_DISABLED_MESSAGE,
  isTargetGroceryBannerName,
  parseOverpassElements,
  resolveOsmAddressLocality,
  resolveOsmFoodRetailDisplayName,
  resolveOverpassEndpoints,
  shouldKeepGroceryMapPin,
  shouldKeepOsmFoodRetailShop,
} from "@/lib/osm-food-retail-discovery";
import { getProviderRolloutForStore } from "@/lib/provider-rollout";

describe("osm food retail discovery", () => {
  it("returns deterministic fixture stores near ZIP 23111", async () => {
    const result = await discoverFoodRetailStoresNearLocation({
      latitude: 37.6085,
      longitude: -77.3321,
      radiusMiles: 12,
      zipCode: "23111",
      useFixture: true,
    });

    expect(result.source).toBe("fixture");
    expect(result.stores.length).toBeGreaterThan(0);
    expect(result.stores.some((store) => store.name.includes("Costco"))).toBe(true);
    expect(buildOsmCatalogStoreId(result.stores[0]!)).toMatch(/^osm-(node|way)-\d+$/);
    expect(buildOsmCatalogStoreId(result.stores[0]!, { fixture: true })).toMatch(
      /^fixture-osm-(node|way)-\d+$/,
    );
  });

  it("returns no fixture stores outside the known fixture ZIP", async () => {
    const result = await discoverFoodRetailStoresNearLocation({
      latitude: 33.75,
      longitude: -84.39,
      radiusMiles: 8,
      zipCode: "30301",
      useFixture: true,
    });

    expect(result.stores).toHaveLength(0);
  });

  it("filters fixture OSM by search coordinates when ZIP is omitted", async () => {
    const near = await discoverFoodRetailStoresNearLocation({
      latitude: 37.6085,
      longitude: -77.3321,
      radiusMiles: 12,
      useFixture: true,
    });
    expect(near.stores.length).toBeGreaterThan(0);

    const far = await discoverFoodRetailStoresNearLocation({
      latitude: 33.75,
      longitude: -84.39,
      radiusMiles: 8,
      useFixture: true,
    });
    expect(far.stores).toHaveLength(0);
  });

  it("prefers brand over missing name for Food Lion-like OSM elements", () => {
    const stores = parseOverpassElements({
      elements: [
        {
          type: "node",
          id: 700001,
          lat: 37.61,
          lon: -77.33,
          tags: {
            brand: "Food Lion",
            shop: "supermarket",
            "addr:city": "Mechanicsville",
            "addr:state": "VA",
          },
        },
      ],
    });

    expect(stores).toHaveLength(1);
    expect(stores[0]?.name).toBe("Food Lion");
    expect(getProviderRolloutForStore(stores[0]!.name).chain).toBe("food-lion");
  });

  it("resolveOsmFoodRetailDisplayName uses brand then operator then name", () => {
    expect(resolveOsmFoodRetailDisplayName({ brand: "Food Lion", name: "FL #1234" })).toBe(
      "Food Lion",
    );
    expect(resolveOsmFoodRetailDisplayName({ operator: "Ahold Delhaize", shop: "supermarket" })).toBe(
      "Ahold Delhaize",
    );
    expect(resolveOsmFoodRetailDisplayName({ name: "Neighborhood Market" })).toBe(
      "Neighborhood Market",
    );
  });

  it("exports a grocery-only shop tag allowlist without general retail tags", () => {
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).toContain("supermarket");
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).toContain("grocery");
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).not.toContain("bakery");
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).not.toContain("department_store");
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).not.toContain("variety_store");
    expect(GROCERY_OSM_SHOP_TAG_ALLOWLIST).not.toContain("general");
    expect(isAllowedGroceryOsmShopTag("supermarket")).toBe(true);
    expect(isAllowedGroceryOsmShopTag("grocery")).toBe(true);
    expect(isAllowedGroceryOsmShopTag("department_store")).toBe(false);
    expect(isAllowedGroceryOsmShopTag("variety_store")).toBe(false);
  });

  it("drops fuel places and keeps a supermarket whose name mentions fuel", () => {
    const stores = parseOverpassElements({
      elements: [
        {
          type: "node",
          id: 810001,
          lat: 37.6,
          lon: -77.35,
          tags: { name: "Shell", amenity: "fueling_station" },
        },
        {
          type: "node",
          id: 810002,
          lat: 37.61,
          lon: -77.35,
          tags: { name: "Kroger Fuel Center", shop: "gas_station" },
        },
        {
          type: "node",
          id: 810003,
          lat: 37.62,
          lon: -77.35,
          tags: { name: "Kroger Fuel Center", shop: "supermarket" },
        },
      ],
    });
    expect(stores.map((store) => store.osmId)).toEqual([810003]);
  });

  it("keeps grocery shops and weekly-ad chains, and drops other department and variety stores", () => {
    const stores = parseOverpassElements({
      elements: [
        {
          type: "node",
          id: 800001,
          lat: 37.6,
          lon: -77.35,
          tags: { name: "Marshalls", shop: "department_store" },
        },
        {
          type: "node",
          id: 800002,
          lat: 37.61,
          lon: -77.35,
          tags: { name: "Five Below", shop: "variety_store" },
        },
        {
          type: "node",
          id: 800003,
          lat: 37.61,
          lon: -77.34,
          tags: { name: "Kohl's", shop: "department_store" },
        },
        {
          type: "node",
          id: 800004,
          lat: 37.61,
          lon: -77.33,
          tags: {
            brand: "Food Lion",
            shop: "supermarket",
            "addr:city": "Mechanicsville",
            "addr:state": "VA",
          },
        },
        {
          type: "node",
          id: 800005,
          lat: 37.62,
          lon: -77.32,
          tags: { name: "Wawa", shop: "convenience" },
        },
        {
          type: "node",
          id: 800006,
          lat: 37.6,
          lon: -77.31,
          tags: { name: "Target", shop: "department_store" },
        },
      ],
    });

    expect(stores.map((store) => store.name)).toEqual(["Food Lion", "Target"]);
    expect(stores.find((store) => store.name === "Target")?.kind).toBe("big-box");
    expect(shouldKeepOsmFoodRetailShop("department_store", "Target")).toBe(true);
    expect(shouldKeepOsmFoodRetailShop("department_store", "Marshalls")).toBe(false);
    expect(shouldKeepOsmFoodRetailShop("variety_store", "Dollar General")).toBe(true);
    expect(shouldKeepOsmFoodRetailShop("variety_store", "Five Below")).toBe(false);
    expect(shouldKeepOsmFoodRetailShop("bakery", "Cosmic Cookies Bakey")).toBe(false);
    expect(shouldKeepOsmFoodRetailShop("convenience", "Wawa")).toBe(false);
    expect(shouldKeepGroceryMapPin({ shopTag: "convenience", name: "Stella's Grocery" })).toBe(true);
    expect(shouldKeepGroceryMapPin({ shopTag: "convenience", name: "Oceans Grocery" })).toBe(true);
    expect(
      shouldKeepGroceryMapPin({
        shopTag: "convenience",
        name: "Nick's Produce & International Food Market",
      }),
    ).toBe(true);
    expect(shouldKeepGroceryMapPin({ shopTag: "convenience", name: "7-Eleven" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ shopTag: "convenience", name: "Fas Mart" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ shopTag: "convenience", name: "24/7 Market" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ shopTag: "fuel", name: "Stella's Grocery" })).toBe(false);
    expect(
      shouldKeepGroceryMapPin({
        shopTag: "convenience",
        amenity: "fuel",
        name: "Stella's Grocery",
      }),
    ).toBe(false);
    expect(shouldKeepOsmFoodRetailShop("supermarket", "Fixture Market")).toBe(true);
    expect(shouldKeepOsmFoodRetailShop("grocery", "Fixture Small Grocer")).toBe(true);
    expect(shouldKeepOsmFoodRetailShop("greengrocer", "Fixture Greens")).toBe(true);
    expect(shouldKeepOsmFoodRetailShop("wholesale", "Fixture Wholesale")).toBe(true);
    expect(isTargetGroceryBannerName("Target Optical")).toBe(false);
  });

  it("keeps a weekly-ad chain name only when a shop tag is present", () => {
    expect(shouldKeepGroceryMapPin({ name: "Food Lion" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ name: "Food Lion", brand: "Food Lion" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ name: "Target", amenity: "pharmacy" })).toBe(false);
    expect(shouldKeepGroceryMapPin({ shopTag: "supermarket", name: "Food Lion" })).toBe(true);
    expect(shouldKeepGroceryMapPin({ shopTag: "variety_store", name: "Dollar General" })).toBe(true);
    expect(shouldKeepGroceryMapPin({ shopTag: "department_store", name: "Target" })).toBe(true);

    const stores = parseOverpassElements({
      elements: [
        {
          type: "way",
          id: 800007,
          center: { lat: 37.63, lon: -77.3 },
          tags: { name: "Food Lion", building: "retail" },
        },
        {
          type: "node",
          id: 800008,
          lat: 37.64,
          lon: -77.29,
          tags: { name: "Target", amenity: "pharmacy" },
        },
        {
          type: "node",
          id: 800009,
          lat: 37.65,
          lon: -77.28,
          tags: { name: "Food Lion", shop: "supermarket" },
        },
        {
          type: "node",
          id: 800010,
          lat: 37.66,
          lon: -77.27,
          tags: { name: "Dollar General", shop: "variety_store" },
        },
      ],
    });
    expect(stores.map((store) => store.osmId)).toEqual([800009, 800010]);
  });

  it("honors YUM4LESS_OSM_OVERPASS_URL as the first endpoint", () => {
    const previous = process.env.YUM4LESS_OSM_OVERPASS_URL;
    process.env.YUM4LESS_OSM_OVERPASS_URL = "https://overpass.kumi.systems/api/interpreter";

    try {
      expect(resolveOverpassEndpoints()[0]).toBe(
        "https://overpass.kumi.systems/api/interpreter",
      );
    } finally {
      if (previous === undefined) {
        delete process.env.YUM4LESS_OSM_OVERPASS_URL;
      } else {
        process.env.YUM4LESS_OSM_OVERPASS_URL = previous;
      }
    }
  });

  it("retries Overpass fetch on timeout before returning empty stores", async () => {
    const previousAttempts = process.env.YUM4LESS_OSM_OVERPASS_MAX_ATTEMPTS;
    process.env.YUM4LESS_OSM_OVERPASS_MAX_ATTEMPTS = "2";

    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("TimeoutError"))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          elements: [
            {
              type: "node",
              id: 900001,
              lat: 37.61,
              lon: -77.33,
              tags: {
                brand: "Aldi",
                shop: "supermarket",
                "addr:city": "Mechanicsville",
                "addr:state": "VA",
              },
            },
          ],
        }),
      });

    vi.stubGlobal("fetch", fetchMock);

    try {
      const result = await discoverFoodRetailStoresNearLocation({
        latitude: 37.6085,
        longitude: -77.3321,
        radiusMiles: 5,
        zipCode: "23112",
        useFixture: false,
      });

      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(result.stores.some((store) => store.name === "Aldi")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      if (previousAttempts === undefined) {
        delete process.env.YUM4LESS_OSM_OVERPASS_MAX_ATTEMPTS;
      } else {
        process.env.YUM4LESS_OSM_OVERPASS_MAX_ATTEMPTS = previousAttempts;
      }
    }
  });

  it("does not call Overpass when YUM4LESS_OSM_OVERPASS_DISABLED is set", async () => {
    const previous = process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
    process.env.YUM4LESS_OSM_OVERPASS_DISABLED = "1";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      const result = await discoverFoodRetailStoresNearLocation({
        latitude: 37.6085,
        longitude: -77.3321,
        radiusMiles: 8,
        zipCode: "28269",
        useFixture: false,
      });

      expect(isOsmOverpassDisabled()).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result).toEqual({
        stores: [],
        source: "openstreetmap-overpass",
        message: OSM_OVERPASS_DISABLED_MESSAGE,
      });
    } finally {
      vi.unstubAllGlobals();
      if (previous === undefined) {
        delete process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
      } else {
        process.env.YUM4LESS_OSM_OVERPASS_DISABLED = previous;
      }
    }
  });

  it("still returns fixture stores when the live lookup is turned off", async () => {
    const previous = process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
    process.env.YUM4LESS_OSM_OVERPASS_DISABLED = "1";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    try {
      const result = await discoverFoodRetailStoresNearLocation({
        latitude: 37.6085,
        longitude: -77.3321,
        radiusMiles: 8,
        useFixture: true,
      });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.source).toBe("fixture");
      expect(result.stores.length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
      if (previous === undefined) {
        delete process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
      } else {
        process.env.YUM4LESS_OSM_OVERPASS_DISABLED = previous;
      }
    }
  });

  it("reads town/suburb tags and leaves missing OSM address blank instead of Unknown", () => {
    expect(resolveOsmAddressLocality({ "addr:town": "Ashland", "addr:state": "VA" })).toEqual(
      { city: "Ashland", state: "VA" },
    );
    expect(resolveOsmAddressLocality({})).toEqual({ city: "", state: "" });

    const stores = parseOverpassElements({
      elements: [
        {
          type: "node",
          id: 800010,
          lat: 37.61,
          lon: -77.33,
          tags: { name: "Neighborhood Market", shop: "grocery" },
        },
        {
          type: "node",
          id: 800011,
          lat: 37.62,
          lon: -77.34,
          tags: { name: "7-Eleven", shop: "convenience" },
        },
      ],
    });

    expect(stores).toHaveLength(1);
    expect(stores.map((store) => store.name)).toEqual(["Neighborhood Market"]);
    expect(stores[0]?.city).toBe("");
    expect(stores[0]?.state).toBe("");
  });
});
