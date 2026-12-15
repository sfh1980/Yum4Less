import { describe, expect, it, vi } from "vitest";
import {
  catalogIdForRetailerStore,
  resolveNightlyAnchorStoreIds,
} from "@/lib/weekly-ad-ingestion/nightly-anchor-store";

describe("nightly anchor store", () => {
  it("matches the retailer number the adapter resolved to the admitted catalog row", () => {
    expect(
      catalogIdForRetailerStore({
        chain: "publix",
        retailerStoreId: "1588",
        stores: [
          { id: "publix-1626", sourceStoreId: "1626" },
          { id: "publix-1588", sourceStoreId: "01588" },
        ],
      }),
    ).toBe("publix-1588");
    expect(
      catalogIdForRetailerStore({
        chain: "whole-foods",
        retailerStoreId: "10257",
        stores: [{ id: "whole-foods-10257", sourceStoreId: null }],
      }),
    ).toBe("whole-foods-10257");
  });

  it("asks only ranked store-page adapters, and skips them in fixture mode", async () => {
    const resolveNightlyRetailerStoreId = vi.fn(async () => "1588");
    const clients = [
      { chain: "aldi" },
      { chain: "publix", resolveNightlyRetailerStoreId },
      { chain: "target", resolveNightlyRetailerStoreId: vi.fn(async () => "1234") },
    ];
    const stores = [{ id: "publix-1588", chain: "publix", sourceStoreId: "1588" }];
    const ranked = new Set(["aldi", "publix"]);

    await expect(
      resolveNightlyAnchorStoreIds({
        zipCode: "23005",
        rankedChainIds: ranked,
        stores,
        clients,
        fixtureMode: true,
      }),
    ).resolves.toEqual(new Map());
    expect(resolveNightlyRetailerStoreId).not.toHaveBeenCalled();

    await expect(
      resolveNightlyAnchorStoreIds({
        zipCode: "23005",
        rankedChainIds: ranked,
        stores,
        clients,
        fixtureMode: false,
      }),
    ).resolves.toEqual(new Map([["publix", "publix-1588"]]));
    expect(resolveNightlyRetailerStoreId).toHaveBeenCalledWith("23005");
  });
});
