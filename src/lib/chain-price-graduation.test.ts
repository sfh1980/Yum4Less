import { describe, expect, it } from "vitest";
import {
  PRICE_GRADUATION_GOOD_NIGHTS,
  chainsPricedTonight,
  graduationProgressAfterNight,
  nightCountsAsPriced,
} from "@/lib/chain-price-graduation";
import { osmCatalogStoreStays } from "@/lib/osm-catalog-admission";

describe("chain price graduation", () => {
  it("counts a night only when a store was priced", () => {
    expect(nightCountsAsPriced({ status: "error", syncedCount: 0, skippedCount: 4 })).toBe(
      false,
    );
    expect(nightCountsAsPriced({ status: "error", syncedCount: 2, skippedCount: 0 })).toBe(
      true,
    );
    expect(nightCountsAsPriced({ status: "cached", syncedCount: 0, skippedCount: 3 })).toBe(
      true,
    );
    expect(
      chainsPricedTonight({
        results: [
          { chain: "target", status: "error" },
          { chain: "publix", status: "live" },
        ],
        syncSummaries: [
          { chain: "target", syncedCount: 0, skippedCount: 0 },
          { chain: "publix", syncedCount: 0, skippedCount: 5 },
        ],
      }),
    ).toEqual(["publix"]);
  });

  it("graduates on the third good night and leaves a graduated chain unchanged", () => {
    expect(PRICE_GRADUATION_GOOD_NIGHTS).toBe(3);
    expect(
      graduationProgressAfterNight({
        alreadyGraduated: false,
        pricedGoodNights: 2,
        pricedTonight: true,
      }),
    ).toEqual({ pricedGoodNights: 3, priceGraduated: true });
    expect(
      graduationProgressAfterNight({
        alreadyGraduated: true,
        pricedGoodNights: 3,
        pricedTonight: false,
      }).priceGraduated,
    ).toBe(true);
    expect(
      graduationProgressAfterNight({
        alreadyGraduated: false,
        pricedGoodNights: 0,
        pricedTonight: false,
      }),
    ).toEqual({ pricedGoodNights: 0, priceGraduated: false });
  });
});

describe("osm catalog admission", () => {
  it("hides an osm row that is not an open grocery-file place", () => {
    expect(
      osmCatalogStoreStays({
        id: "osm-way-seven",
        name: "7-Eleven",
        groceryPlaceOpen: false,
        shopTag: null,
      }),
    ).toBe(false);
    expect(
      osmCatalogStoreStays({
        id: "publix-1566",
        name: "Virginia Center Marketplace",
        groceryPlaceOpen: false,
        shopTag: null,
      }),
    ).toBe(true);
  });

  it("hides an open grocery-file row when the shop tag fails the keep rule", () => {
    expect(
      osmCatalogStoreStays({
        id: "osm-node-bakery",
        name: "Corner Bakery",
        groceryPlaceOpen: true,
        shopTag: "bakery",
      }),
    ).toBe(false);
    expect(
      osmCatalogStoreStays({
        id: "osm-node-lion",
        name: "Food Lion",
        groceryPlaceOpen: true,
        shopTag: "supermarket",
      }),
    ).toBe(true);
  });
});
