import { describe, expect, it } from "vitest";
import { morningScopeInvariantLines } from "@/lib/owner/morning-scope-invariants";

describe("morning scope invariant lines", () => {
  it("prints both counts and stays quiet when they are zero", () => {
    const result = morningScopeInvariantLines({
      outsideActiveZipPricedLastDay: 0,
      inScopeZeroRowStores: 0,
    });
    expect(result.lines).toEqual([
      "Stores outside active ZIPs with prices fetched in the last day: 0.",
      "In-scope stores with 0 rows that aren't parked or waiting for approval: 0.",
    ]);
    expect(result.needsAttention).toBe(false);
  });

  it("marks Needs you when an out-of-scope store was priced", () => {
    const result = morningScopeInvariantLines({
      outsideActiveZipPricedLastDay: 2,
      inScopeZeroRowStores: 0,
    });
    expect(result.lines[0]).toBe(
      "Stores outside active ZIPs with prices fetched in the last day: 2.",
    );
    expect(result.needsAttention).toBe(true);
  });

  it("marks Needs you when an in-scope store has 0 rows", () => {
    const result = morningScopeInvariantLines({
      outsideActiveZipPricedLastDay: 0,
      inScopeZeroRowStores: 3,
    });
    expect(result.lines[1]).toBe(
      "In-scope stores with 0 rows that aren't parked or waiting for approval: 3.",
    );
    expect(result.needsAttention).toBe(true);
  });
});
