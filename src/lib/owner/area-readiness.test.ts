import { describe, expect, it } from "vitest";
import {
  buildAreaReadinessZip,
  readinessGapForChain,
  SAME_AD_AS_ANCHOR_NOT_CHECKED,
  type AreaReadinessRegistryChain,
} from "@/lib/owner/area-readiness";

const registry: AreaReadinessRegistryChain[] = [
  {
    chainId: "kroger",
    displayName: "Kroger",
    weeklyAdEligible: true,
    shopperRanked: true,
    officialPricingAdapter: "kroger-official-api",
    sortOrder: 10,
  },
  {
    chainId: "food-lion",
    displayName: "Food Lion",
    weeklyAdEligible: true,
    shopperRanked: true,
    officialPricingAdapter: null,
    sortOrder: 40,
  },
  {
    chainId: "walmart",
    displayName: "Walmart",
    weeklyAdEligible: true,
    shopperRanked: false,
    officialPricingAdapter: null,
    sortOrder: 60,
  },
  {
    chainId: "bjs",
    displayName: "BJ's",
    weeklyAdEligible: false,
    shopperRanked: false,
    officialPricingAdapter: null,
    sortOrder: 90,
  },
  {
    chainId: "aldi",
    displayName: "Aldi",
    weeklyAdEligible: true,
    shopperRanked: true,
    officialPricingAdapter: null,
    sortOrder: 20,
  },
];

describe("area readiness gap labels", () => {
  it("picks one label in pipeline order", () => {
    expect(
      readinessGapForChain({
        pinCount: 0,
        pinsInStores: 0,
        hasWorkingAdapter: true,
        parked: false,
        outsideCluster: true,
        freshPriceRows: 0,
        gatesPassed: false,
      }),
    ).toBe("no pin");
    expect(
      readinessGapForChain({
        pinCount: 4,
        pinsInStores: 0,
        hasWorkingAdapter: true,
        parked: false,
        outsideCluster: true,
        freshPriceRows: 0,
        gatesPassed: false,
      }),
    ).toBe("pin not in stores");
    expect(
      readinessGapForChain({
        pinCount: 1,
        pinsInStores: 1,
        hasWorkingAdapter: false,
        parked: false,
        outsideCluster: true,
        freshPriceRows: 0,
        gatesPassed: false,
      }),
    ).toBe("no adapter");
    expect(
      readinessGapForChain({
        pinCount: 1,
        pinsInStores: 1,
        hasWorkingAdapter: true,
        parked: true,
        outsideCluster: true,
        freshPriceRows: 3,
        gatesPassed: false,
      }),
    ).toBe("parked");
    expect(
      readinessGapForChain({
        pinCount: 1,
        pinsInStores: 1,
        hasWorkingAdapter: true,
        parked: false,
        outsideCluster: true,
        freshPriceRows: 0,
        gatesPassed: false,
      }),
    ).toBe("outside cluster");
    expect(
      readinessGapForChain({
        pinCount: 1,
        pinsInStores: 1,
        hasWorkingAdapter: true,
        parked: false,
        outsideCluster: false,
        freshPriceRows: 2,
        gatesPassed: false,
      }),
    ).toBe("rows in but gates not passed");
    expect(
      readinessGapForChain({
        pinCount: 1,
        pinsInStores: 1,
        hasWorkingAdapter: true,
        parked: false,
        outsideCluster: false,
        freshPriceRows: 8,
        gatesPassed: true,
      }),
    ).toBeNull();
  });

  it("shows a rural 26 mile ZIP with its store count, chain gaps, and an unchecked same-ad column", () => {
    const foodLionPins = Array.from({ length: 24 }, (_, index) => ({
      id: `osm-node-${index}`,
      chainId: "food-lion",
      storeId: null,
    }));
    const report = buildAreaReadinessZip({
      zipCode: "28269",
      densityClass: "rural",
      radiusMiles: 26,
      inFlyerCluster: false,
      pins: [
        ...foodLionPins,
        { id: "osm-node-kroger", chainId: "kroger", storeId: "kroger-charlotte" },
        { id: "osm-node-walmart", chainId: "walmart", storeId: "walmart-charlotte" },
      ],
      stores: [
        { id: "kroger-charlotte", chainId: "kroger", freshPriceRows: 0, gatesPassed: false },
        { id: "walmart-charlotte", chainId: "walmart", freshPriceRows: 0, gatesPassed: false },
      ],
      registry,
    });

    expect(report.densityClass).toBe("rural");
    expect(report.radiusMiles).toBe(26);
    expect(report.groceryPinCount).toBe(26);
    expect(report.storeCount).toBe(2);
    expect(report.cluster).toBe("outside the flyer cluster");
    expect(report.chains.find((chain) => chain.chainId === "food-lion")).toMatchObject({
      pinCount: 24,
      storeCount: 0,
      adapter: "working",
      gap: "pin not in stores",
      sameAdAsAnchor: SAME_AD_AS_ANCHOR_NOT_CHECKED,
    });
    expect(report.chains.find((chain) => chain.chainId === "kroger")?.gap).toBe(
      "outside cluster",
    );
    expect(report.chains.find((chain) => chain.chainId === "walmart")).toMatchObject({
      adapter: "parked",
      gap: "parked",
      sameAdAsAnchor: SAME_AD_AS_ANCHOR_NOT_CHECKED,
    });
    expect(report.chains.find((chain) => chain.chainId === "aldi")?.gap).toBe("no pin");
    expect(report.chains.every((chain) => chain.sameAdAsAnchor === "not checked yet")).toBe(
      true,
    );
  });
});
