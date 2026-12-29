import { describe, expect, it } from "vitest";
import { morningScopeInvariantLines } from "@/lib/owner/morning-scope-invariants";

const quiet = {
  outsideActiveZipPricedLastDay: 0,
  inScopeZeroRowStores: 0,
  missingOutlineZipCodes: [] as string[],
  massDropGuardEvents: [] as Array<{
    jobName: string;
    pricedStoreCount: number;
    dropStoreCount: number;
  }>,
};

describe("morning scope invariant lines", () => {
  it("prints both counts and stays quiet when they are zero", () => {
    const result = morningScopeInvariantLines(quiet);
    expect(result.lines).toEqual([
      "Stores outside active ZIPs with prices fetched in the last day: 0.",
      "In-scope stores with 0 rows that aren't parked or waiting for approval: 0.",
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

  it("marks Needs you when an in-scope store has 0 rows", () => {
    const result = morningScopeInvariantLines({
      ...quiet,
      inScopeZeroRowStores: 3,
    });
    expect(result.lines[1]).toBe(
      "In-scope stores with 0 rows that aren't parked or waiting for approval: 3.",
    );
    expect(result.needsAttention).toBe(true);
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
