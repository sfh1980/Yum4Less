import { describe, expect, it } from "vitest";
import {
  chainHasActivePricePath,
  morningScopeInvariantLines,
} from "@/lib/owner/morning-scope-invariants";

const quiet = {
  outsideActiveZipPricedLastDay: 0,
  inScopeZeroRowStores: 0,
  inScopeZeroRowByChain: [] as Array<{
    chainId: string;
    displayName: string;
    count: number;
  }>,
  inScopeNoPriceSourceStores: 0,
  missingOutlineZipCodes: [] as string[],
  massDropGuardEvents: [] as Array<{
    jobName: string;
    pricedStoreCount: number;
    dropStoreCount: number;
  }>,
};

describe("morning scope invariant lines", () => {
  it("prints the narrowed 0-row count and the no-price-source line", () => {
    const result = morningScopeInvariantLines(quiet);
    expect(result.lines).toEqual([
      "Stores outside active ZIPs with prices fetched in the last day: 0.",
      "In-scope stores with 0 rows on chains that have a price path: 0.",
      "In-scope stores with no price source: 0.",
    ]);
    expect(result.needsAttention).toBe(false);
  });

  it("marks Needs you when an out-of-scope store was priced", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      outsideActiveZipPricedLastDay: 2,
    });
    expect(result.lines[0]).toBe(
      "Stores outside active ZIPs with prices fetched in the last day: 2.",
    );
    expect(result.needsAttention).toBe(true);
  });

  it("lists 0-row price-path stores per chain and marks Needs you", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      inScopeZeroRowStores: 3,
      inScopeZeroRowByChain: [
        { chainId: "walmart", displayName: "Walmart", count: 3 },
      ],
    });
    expect(result.lines[1]).toBe(
      "In-scope stores with 0 rows on chains that have a price path: 3 (Walmart 3).",
    );
    expect(result.needsAttention).toBe(true);
  });

  it("does not mark Needs you for stores with no price source", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      inScopeNoPriceSourceStores: 228,
    });
    expect(result.lines).toContain("In-scope stores with no price source: 228.");
    expect(result.needsAttention).toBe(false);
  });

  it("marks Needs you when an active ZIP has no saved outline", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      missingOutlineZipCodes: ["23111"],
    });
    expect(result.lines).toContain("ZIP 23111 has no saved outline.");
    expect(result.needsAttention).toBe(true);
  });

  it("marks Needs you when a job tripped the mass-drop guard", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      massDropGuardEvents: [
        { jobName: "weekly-ad", pricedStoreCount: 10, dropStoreCount: 4 },
      ],
    });
    expect(result.lines.at(-1)).toContain("weekly-ad kept 4 of 10");
    expect(result.needsAttention).toBe(true);
  });
});

describe("chain price path", () => {
  it("counts a ranked weekly-ad chain and an official API chain", () => {
    expect(
      chainHasActivePricePath({
        weeklyAdEligible: true,
        shopperRanked: true,
        promotionBlocked: false,
        officialPricingAdapter: null,
      }),
    ).toBe(true);
    expect(
      chainHasActivePricePath({
        weeklyAdEligible: false,
        shopperRanked: true,
        promotionBlocked: false,
        officialPricingAdapter: "kroger-official-api",
      }),
    ).toBe(true);
  });

  it("leaves a parked weekly-ad chain and a map-only grocer out of the price path", () => {
    expect(
      chainHasActivePricePath({
        weeklyAdEligible: true,
        shopperRanked: false,
        promotionBlocked: true,
        officialPricingAdapter: null,
      }),
    ).toBe(false);
    expect(
      chainHasActivePricePath({
        weeklyAdEligible: false,
        shopperRanked: false,
        promotionBlocked: false,
        officialPricingAdapter: null,
      }),
    ).toBe(false);
  });
});
