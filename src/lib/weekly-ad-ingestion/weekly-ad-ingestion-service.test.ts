import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldFailWeeklyAdIngestExit } from "@/lib/ingest/ingest-script-exit-policy";
import { getSaleConfidence } from "@/lib/sale-confidence";
import { createAldiWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/aldi-weekly-ad-ingestion";
import {
  getWeeklyAdIngestionClients,
  runWeeklyAdIngestionForStores,
  type WeeklyAdIngestFlyerCluster,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-service";
import * as weeklyAdFlyerHash from "@/lib/weekly-ad-ingestion/weekly-ad-flyer-hash";
import * as weeklyAdOfferSync from "@/lib/weekly-ad-ingestion/weekly-ad-offer-sync";
import * as priceObservationWrites from "@/lib/price-observation-writes";

const originalFixtureFlag = process.env.YUM4LESS_WEEKLY_AD_FIXTURE;

describe("weekly ad ingestion service", () => {
  beforeEach(() => {
    process.env.YUM4LESS_WEEKLY_AD_FIXTURE = "1";
  });

  afterEach(() => {
    if (originalFixtureFlag === undefined) {
      delete process.env.YUM4LESS_WEEKLY_AD_FIXTURE;
    } else {
      process.env.YUM4LESS_WEEKLY_AD_FIXTURE = originalFixtureFlag;
    }
  });

  it("registers live scrapers for nine configured chains including Whole Foods", () => {
    const clients = getWeeklyAdIngestionClients();

    expect(clients.map((client) => client.chain)).toEqual([
      "aldi",
      "food-lion",
      "publix",
      "kroger",
      "walmart",
      "lidl",
      "dollar-general",
      "target",
      "whole-foods",
    ]);
    expect(clients.find((client) => client.chain === "aldi")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "food-lion")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "publix")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "kroger")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "walmart")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "lidl")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "dollar-general")?.configured).toBe(
      true,
    );
    expect(clients.find((client) => client.chain === "target")?.configured).toBe(true);
    expect(clients.find((client) => client.chain === "whole-foods")?.configured).toBe(
      true,
    );
  });

  it("parses and matches Aldi fixture offers for tracked ingredients", async () => {
    const client = createAldiWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "aldi",
      storeId: "aldi-mechanicsville",
      storeName: "Aldi",
      zipCode: "23111",
      trackedIngredientIds: ["chicken-thighs", "broccoli", "spinach", "black-beans"],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.length).toBeGreaterThan(0);
    expect(result.offers.some((offer) => offer.ingredientId === "chicken-thighs")).toBe(
      true,
    );
    expect(result.offers.some((offer) => offer.ingredientId === "black-beans")).toBe(true);
  });

  it("runs ingestion across nearby stores without requiring DB persistence", async () => {
    const { results } = await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "aldi-mechanicsville", name: "Aldi", chain: "aldi" },
        { id: "food-lion-mechanicsville", name: "Food Lion", chain: "food-lion" },
        { id: "publix-1626", name: "Publix", chain: "publix" },
      ],
      zipCode: "23111",
      persistToDatabase: false,
    });

    expect(results).toHaveLength(3);
    expect(results.find((result) => result.chain === "aldi")?.offers.length).toBeGreaterThan(
      0,
    );
    expect(
      results.find((result) => result.chain === "food-lion")?.offers.length,
    ).toBeGreaterThan(0);
    expect(
      results.find((result) => result.chain === "publix")?.offers.length,
    ).toBeGreaterThan(0);
  });

  it("throws when weekly-ad ingest is called without a ZIP", async () => {
    await expect(
      runWeeklyAdIngestionForStores({
        nearbyStores: [{ id: "aldi-mechanicsville", name: "Aldi", chain: "aldi" }],
        zipCode: "",
        persistToDatabase: false,
      }),
    ).rejects.toThrow(/no default market ZIP/i);
  });

  it("fans out one Kroger weekly-ad ingest to every Kroger store id when persisting", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "kroger",
        storeId: "kroger-mechanicsville",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });

    await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "kroger-mechanicsville", name: "Kroger", chain: "kroger" },
        { id: "kroger-02900529", name: "Kroger Marketplace", chain: "kroger" },
      ],
      zipCode: "23111",
      persistToDatabase: true,
    });

    expect(purgeSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledTimes(2);
    const syncedStoreIds = syncSpy.mock.calls.map(
      (call) => call[0]?.result.offers[0]?.storeId,
    );
    expect(syncedStoreIds.sort()).toEqual(["kroger-02900529", "kroger-mechanicsville"]);

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("fans out one Aldi weekly-ad ingest to every Aldi store id when persisting", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "aldi",
        storeId: "aldi-mechanicsville",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });

    const { results } = await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "aldi-mechanicsville", name: "ALDI", chain: "aldi" },
        { id: "osm-node-6531578976", name: "ALDI", chain: "aldi" },
      ],
      zipCode: "23111",
      persistToDatabase: true,
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.chain).toBe("aldi");
    expect(syncSpy).toHaveBeenCalledTimes(2);
    expect(
      syncSpy.mock.calls.map((call) => call[0]?.result.offers[0]?.storeId).sort(),
    ).toEqual(["aldi-mechanicsville", "osm-node-6531578976"]);

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("limits the opening purge to the named source", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "whole-foods",
        storeId: "whole-foods-10257",
        syncedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });

    await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "whole-foods-10257", name: "Whole Foods", chain: "whole-foods" },
        { id: "aldi-mechanicsville", name: "ALDI", chain: "aldi" },
      ],
      zipCode: "23111",
      persistToDatabase: true,
      purgeSourceName: "whole-foods-weekly-ad-scrape",
    });

    expect(purgeSpy).toHaveBeenCalledWith({
      sourceName: "whole-foods-weekly-ad-scrape",
    });
    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("fans out one Publix weekly-ad ingest to every Publix store id when persisting", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "publix",
        storeId: "publix-1566",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });

    await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "publix-1626", name: "Brandy Creek Commons", chain: "publix" },
        { id: "publix-1566", name: "Nuckols Place", chain: "publix" },
      ],
      zipCode: "23111",
      persistToDatabase: true,
    });

    expect(syncSpy).toHaveBeenCalledTimes(2);
    expect(
      syncSpy.mock.calls.map((call) => call[0]?.result.offers[0]?.storeId).sort(),
    ).toEqual(["publix-1566", "publix-1626"]);

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("fans out one Publix weekly-ad ingest to eleven stores with the hash from before any write", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const hashSpy = vi
      .spyOn(weeklyAdFlyerHash, "readWeeklyAdFlyerHash")
      .mockResolvedValue("flyer-hash-before-run");
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "publix",
        storeId: "publix-1566",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });
    const publixStores = Array.from({ length: 11 }, (_, index) => {
      const id = `publix-${1560 + index}`;
      return { id, name: `Publix ${id}`, chain: "publix" as const };
    });

    await runWeeklyAdIngestionForStores({
      nearbyStores: publixStores,
      zipCode: "23111",
      persistToDatabase: true,
    });

    expect(hashSpy).toHaveBeenCalledTimes(1);
    expect(hashSpy).toHaveBeenCalledWith("publix");
    expect(syncSpy).toHaveBeenCalledTimes(11);
    expect(
      syncSpy.mock.calls.map((call) => call[0]?.previousFlyerHash),
    ).toEqual(Array.from({ length: 11 }, () => "flyer-hash-before-run"));
    expect(
      syncSpy.mock.calls.map((call) => call[0]?.result.offers[0]?.storeId).sort(),
    ).toEqual(publixStores.map((store) => store.id).sort());

    purgeSpy.mockRestore();
    hashSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("prices the 40 in-cluster stores and skips a store admitted only by another cluster", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "aldi",
        storeId: "priced-store-01",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });
    const clusterZips = ["23005", "23111", "23220", "23224"] as const;
    const pricedStores = Array.from({ length: 40 }, (_, index) => {
      const id = `priced-store-${String(index + 1).padStart(2, "0")}`;
      return { id, name: `Aldi ${id}`, chain: "aldi" as const };
    });
    const outsider = {
      id: "other-cluster-store",
      name: "Aldi other cluster",
      chain: "aldi" as const,
    };
    const admittingZipCodesByStoreId = new Map<string, readonly string[]>(
      pricedStores.map((store, index) => [store.id, [clusterZips[index % clusterZips.length]!]]),
    );
    admittingZipCodesByStoreId.set("priced-store-40", ["23005", "28269"]);
    admittingZipCodesByStoreId.set(outsider.id, ["28269"]);
    const groceryFileOnly = {
      id: "osm-node-28269001",
      name: "Aldi grocery file",
      chain: "aldi" as const,
    };
    admittingZipCodesByStoreId.set(groceryFileOnly.id, ["28269"]);
    const flyerCluster: WeeklyAdIngestFlyerCluster = {
      activeZipCodes: [...clusterZips, "28269"],
      touchingByActiveZip: new Map<string, readonly string[]>([
        ["23005", ["23111"]],
        ["23111", ["23220"]],
        ["23220", ["23224"]],
        ["23224", []],
        ["28269", []],
      ]),
      admittingZipCodesByStoreId,
    };

    await runWeeklyAdIngestionForStores({
      nearbyStores: [...pricedStores, outsider, groceryFileOnly],
      zipCode: "23005",
      persistToDatabase: true,
      flyerCluster,
    });

    const syncedStoreIds = syncSpy.mock.calls.map(
      (call) => call[0]?.result.offers[0]?.storeId,
    );
    expect(syncedStoreIds).toHaveLength(40);
    expect(syncedStoreIds).not.toContain("other-cluster-store");
    expect(syncedStoreIds).not.toContain("osm-node-28269001");
    expect(syncedStoreIds).toEqual(expect.arrayContaining(pricedStores.map((store) => store.id)));

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("writes an approved group's store that sits outside the flyer cluster", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockResolvedValue({
        chain: "aldi",
        storeId: "aldi-28269",
        syncedCount: 1,
        skippedCount: 0,
        failedCount: 0,
        retrievalMode: "cached",
        message: "synced",
      });
    const flyerCluster: WeeklyAdIngestFlyerCluster = {
      activeZipCodes: ["23005", "28269"],
      touchingByActiveZip: new Map([
        ["23005", []],
        ["28269", []],
      ]),
      admittingZipCodesByStoreId: new Map([
        ["aldi-23005", ["23005"]],
        ["aldi-28269", ["28269"]],
      ]),
    };

    await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "aldi-23005", name: "Aldi anchor", chain: "aldi" },
        { id: "aldi-28269", name: "Aldi Charlotte", chain: "aldi" },
      ],
      zipCode: "23005",
      persistToDatabase: true,
      flyerCluster,
      groupPlan: [
        {
          chain: "aldi",
          groupKey: "content:charlotte",
          hashGroupKey: "content:charlotte",
          anchorLabel: "28269",
          zipCode: "28269",
          anchorStoreId: "aldi-28269",
          anchorStoreName: "Aldi Charlotte",
          storeIds: ["aldi-28269"],
          action: "fetch",
          reason: null,
          newGroup: true,
          graduated: false,
          failLoud: false,
          outsideState: "NC",
          kind: "content",
        },
      ],
    });

    const syncedStoreIds = syncSpy.mock.calls.map(
      (call) => call[0]?.result.offers[0]?.storeId,
    );
    expect(syncedStoreIds).toContain("aldi-28269");
    expect(syncedStoreIds).not.toContain("aldi-23005");

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
  });

  it("parses Food Lion fixture offers for tracked ingredients", async () => {
    const { createFoodLionWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/food-lion-weekly-ad-ingestion"
    );
    const client = createFoodLionWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "food-lion",
      storeId: "food-lion-mechanicsville",
      storeName: "Food Lion",
      zipCode: "23111",
      trackedIngredientIds: ["chicken-thighs", "broccoli", "spinach", "black-beans"],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "chicken-thighs")).toBe(
      true,
    );
    expect(result.offers.some((offer) => offer.ingredientId === "broccoli")).toBe(true);
  });

  it("parses Publix fixture offers for tracked ingredients", async () => {
    const { createPublixWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/publix-weekly-ad-ingestion"
    );
    const client = createPublixWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "publix",
      storeId: "publix-1626",
      storeName: "Publix",
      zipCode: "23111",
      trackedIngredientIds: ["chicken-thighs", "broccoli", "lemon", "parmesan", "cabbage"],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "chicken-thighs")).toBe(
      true,
    );
    expect(result.offers.some((offer) => offer.ingredientId === "broccoli")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "parmesan")).toBe(true);
  });

  it("parses Lidl fixture offers for tracked ingredients", async () => {
    const { createLidlWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/lidl-weekly-ad-ingestion"
    );
    const client = createLidlWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "lidl",
      storeId: "lidl-mechanicsville",
      storeName: "Lidl",
      zipCode: "23111",
      trackedIngredientIds: ["ground-beef", "salmon-fillet", "bell-peppers", "butter"],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "ground-beef")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "salmon-fillet")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "bell-peppers")).toBe(true);
  });

  it("parses Kroger fixture offers for tracked ingredients", async () => {
    const { createKrogerWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/kroger-weekly-ad-ingestion"
    );
    const client = createKrogerWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "kroger",
      storeId: "kroger-mechanicsville",
      storeName: "Kroger",
      zipCode: "23111",
      trackedIngredientIds: [
        "chicken-thighs",
        "broccoli",
        "baby-potatoes",
        "olive-oil",
        "black-beans",
      ],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "chicken-thighs")).toBe(
      true,
    );
    expect(result.offers.some((offer) => offer.ingredientId === "black-beans")).toBe(true);
  });

  it("parses Walmart fixture offers for tracked ingredients", async () => {
    const { createWalmartWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/walmart-weekly-ad-ingestion"
    );
    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-rocketts",
      storeName: "Walmart Supercenter",
      zipCode: "23111",
      trackedIngredientIds: [
        "black-beans",
        "corn-tortillas",
        "cabbage",
        "lime",
        "tofu",
        "jasmine-rice",
        "olive-oil",
      ],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "black-beans")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "tofu")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "jasmine-rice")).toBe(true);
  });

  it("parses Dollar General fixture offers for tracked pantry ingredients", async () => {
    const { createDollarGeneralWeeklyAdIngestionClient } = await import(
      "@/lib/weekly-ad-ingestion/dollar-general-weekly-ad-ingestion"
    );
    const client = createDollarGeneralWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "dollar-general",
      storeId: "dollar-general-market-highland",
      storeName: "Dollar General Market",
      zipCode: "23111",
      trackedIngredientIds: [
        "spaghetti",
        "black-beans",
        "corn-tortillas",
        "olive-oil",
      ],
    });

    expect(result.status).toBe("cached");
    expect(result.offers.some((offer) => offer.ingredientId === "spaghetti")).toBe(true);
    expect(result.offers.some((offer) => offer.ingredientId === "black-beans")).toBe(true);
  });

  it("keeps the chains around one that throws while saving", async () => {
    const purgeSpy = vi
      .spyOn(priceObservationWrites, "purgeStaleRankedPriceObservations")
      .mockResolvedValue(0);
    const saved: string[] = [];
    const syncSpy = vi
      .spyOn(weeklyAdOfferSync, "syncWeeklyAdOffersToPriceObservations")
      .mockImplementation(async (call) => {
        const chain = call.result.chain;
        if (chain === "food-lion") {
          throw new Error("save failed");
        }
        saved.push(chain);
        return {
          chain,
          storeId: call.result.offers[0]?.storeId ?? "",
          syncedCount: 1,
          skippedCount: 0,
          failedCount: 0,
          retrievalMode: "cached",
          message: "synced",
        };
      });
    const missSpy = vi
      .spyOn(weeklyAdFlyerHash, "recordWeeklyAdPriceMissReason")
      .mockResolvedValue();

    const { results, syncSummaries } = await runWeeklyAdIngestionForStores({
      nearbyStores: [
        { id: "aldi-1", name: "Aldi", chain: "aldi" },
        { id: "food-lion-1", name: "Food Lion", chain: "food-lion" },
        { id: "publix-1", name: "Publix", chain: "publix" },
      ],
      zipCode: "23111",
      persistToDatabase: true,
    });

    expect(saved).toEqual(["aldi", "publix"]);
    expect(results.map((result) => result.chain)).toEqual(["aldi", "food-lion", "publix"]);
    expect(results.find((result) => result.chain === "food-lion")?.status).toBe("error");
    expect(missSpy).toHaveBeenCalledWith({ chain: "food-lion", reason: "fetch-failed" });
    expect(
      shouldFailWeeklyAdIngestExit({
        results,
        syncSummaries,
      }),
    ).toBe(true);

    purgeSpy.mockRestore();
    syncSpy.mockRestore();
    missSpy.mockRestore();
  });
});

describe("weekly ad sale confidence", () => {
  it("labels scraped weekly-ad specials with verify language", () => {
    const confidence = getSaleConfidence({
      saleLabel: "Weekly special",
      freshnessDaysAgo: 0,
      dataSource: "database",
      priceSource: "aldi-weekly-ad-scrape",
      matchConfidence: 0.82,
    });

    expect(confidence.label).toBe("Sale price — estimate only");
    expect(confidence.note).toContain("saved store prices");
  });
});
