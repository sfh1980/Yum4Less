import { describe, expect, it } from "vitest";
import {
  EMPTY_CHAIN_MEMBERSHIP,
  FIXTURE_CHAIN_MEMBERSHIP,
  KNOWN_DINNER_ADAPTER_CHAIN_IDS,
  PARKED_CHAIN_SALE_DISCOVERY_STRATEGY,
  isShopperRankedChain,
  membershipFromRegistryRows,
  membershipFromShopperRankedIds,
  rankedChainIdsHaveKnownAdapters,
  saleStrategySkipsRetailerPage,
} from "@/lib/chain-membership";

describe("chain membership snapshot", () => {
  it("builds ranked ids from registry flags, not from a parallel TypeScript list", () => {
    const membership = membershipFromRegistryRows([
      {
        chainId: "kroger",
        shopperRanked: true,
        settingsSelectable: true,
        weeklyAdEligible: true,
      },
      {
        chainId: "dollar-general",
        shopperRanked: false,
        settingsSelectable: false,
        weeklyAdEligible: true,
      },
      {
        chainId: "target",
        shopperRanked: false,
        settingsSelectable: false,
        weeklyAdEligible: false,
      },
    ]);

    expect(membership.shopperRankedChainIds).toEqual(["kroger"]);
    expect(membership.weeklyAdEligibleChainIds).toEqual([
      "kroger",
      "dollar-general",
    ]);
    expect(isShopperRankedChain(membership, "kroger")).toBe(true);
    expect(isShopperRankedChain(membership, "dollar-general")).toBe(false);
  });

  it("fails closed when the market payload omits ranked ids", () => {
    expect(membershipFromShopperRankedIds(undefined)).toEqual(
      EMPTY_CHAIN_MEMBERSHIP,
    );
    expect(membershipFromShopperRankedIds([])).toEqual(EMPTY_CHAIN_MEMBERSHIP);
  });

  it("treats fixture ranked ids as known dinner adapters", () => {
    expect(
      rankedChainIdsHaveKnownAdapters(FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds),
    ).toBe(true);
    expect(rankedChainIdsHaveKnownAdapters(["kroger", "bjs"])).toBe(false);
    expect(KNOWN_DINNER_ADAPTER_CHAIN_IDS).toContain("walmart");
    expect(KNOWN_DINNER_ADAPTER_CHAIN_IDS).toContain("lidl");
    expect(KNOWN_DINNER_ADAPTER_CHAIN_IDS).toContain("dollar-general");
    expect(FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds).toContain("lidl");
    expect(FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds).toContain("target");
    expect(FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds).toContain(
      "dollar-general",
    );
    expect(FIXTURE_CHAIN_MEMBERSHIP.weeklyAdEligibleChainIds).toContain("lidl");
    expect(FIXTURE_CHAIN_MEMBERSHIP.weeklyAdEligibleChainIds).toContain("walmart");
    expect(FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds).not.toContain("walmart");
    expect(saleStrategySkipsRetailerPage(PARKED_CHAIN_SALE_DISCOVERY_STRATEGY)).toBe(
      true,
    );
    expect(saleStrategySkipsRetailerPage("retailer_html")).toBe(false);
  });

  it("puts only sale_discovery_strategy flipp into the sale-feed dinner path", () => {
    const membership = membershipFromRegistryRows([
      {
        chainId: "walmart",
        shopperRanked: false,
        settingsSelectable: false,
        weeklyAdEligible: true,
        displayName: "Walmart",
        nameMatchFragments: ["walmart"],
        saleDiscoveryStrategy: "hybrid",
      },
      {
        chainId: "aldi",
        shopperRanked: true,
        settingsSelectable: true,
        weeklyAdEligible: true,
        displayName: "Aldi",
        nameMatchFragments: ["aldi"],
        saleDiscoveryStrategy: "flipp",
      },
    ]);

    expect(membership.saleFeedChains?.map((row) => row.chainId)).toEqual(["aldi"]);
    expect(membership.saleDiscoveryStrategyByChainId?.walmart).toBe("hybrid");
    expect(isShopperRankedChain(membership, "walmart")).toBe(false);
  });

  it("does not treat an empty roster as shopper-ranked", () => {
    expect(isShopperRankedChain(EMPTY_CHAIN_MEMBERSHIP, "kroger")).toBe(false);
  });
});
