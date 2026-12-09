import { describe, expect, it, vi } from "vitest";
import { readSameAdHttp } from "@/lib/same-ad/same-ad-http";
import {
  currentAdWeek,
  isChangeoverNight,
  promotionOverlapPercent,
  zipGroupsFromTouching,
} from "@/lib/same-ad/same-ad-group";
import { sameAdMode } from "@/lib/same-ad/same-ad-mode";
import { runSameAdCheck, type SameAdFetchers } from "@/lib/same-ad/same-ad-run";
import type { FlippFlyerSummary } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";

const anchor = "23005";
const zips = ["23005", "23111", "23220"];

function flyer(
  id: number,
  merchant: string,
  validFrom = "2026-12-09",
  validTo = "2026-12-15",
): FlippFlyerSummary {
  return {
    id,
    merchant,
    name: "Weekly Ad",
    categories: ["Grocery"],
    valid_from: validFrom,
    valid_to: validTo,
  };
}

function flippFetchers(
  byZip: Record<string, FlippFlyerSummary[]>,
  extra?: Partial<SameAdFetchers>,
): SameAdFetchers {
  return {
    listFlyers: async (zipCode) => ({ kind: "flyers", flyers: byZip[zipCode] ?? [] }),
    readStorePage: async () => ({ kind: "missing" }),
    readStorePromotions: async () => ({ kind: "missing" }),
    ...extra,
  };
}

describe("same-ad mode from registry columns", () => {
  it("sends a Flipp strategy to the flyer list and a store page to a sample", () => {
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "flipp",
        officialPricingAdapter: null,
        locationStrategy: "map_catalog_only",
        flippMerchantName: "Food Lion",
        weeklyAdAdapter: "food-lion-weekly-ad",
      }),
    ).toBe("flipp_regional");
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "hybrid",
        officialPricingAdapter: "kroger-official-api",
        locationStrategy: "kroger_api",
        flippMerchantName: "Kroger",
        weeklyAdAdapter: "kroger-weekly-ad",
      }),
    ).toBe("flipp_regional");
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "hybrid",
        officialPricingAdapter: null,
        locationStrategy: "map_catalog_only",
        flippMerchantName: "Walmart",
        weeklyAdAdapter: "walmart-weekly-ad",
      }),
    ).toBe("flipp_regional");
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "hybrid",
        officialPricingAdapter: null,
        locationStrategy: "publix_locator",
        flippMerchantName: "Publix",
        weeklyAdAdapter: "publix-weekly-ad",
      }),
    ).toBe("store_page");
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "retailer_json",
        officialPricingAdapter: null,
        locationStrategy: "locator_then_catalog",
        flippMerchantName: null,
        weeklyAdAdapter: "target-weekly-ad",
      }),
    ).toBe("store_promotions");
    expect(
      sameAdMode({
        saleDiscoveryStrategy: "retailer_html",
        officialPricingAdapter: null,
        locationStrategy: "map_catalog_only",
        flippMerchantName: null,
        weeklyAdAdapter: "whole-foods-weekly-ad",
      }),
    ).toBe("store_promotions");
  });
});

describe("same-ad flyer groups", () => {
  const chains = [
    {
      chainId: "food-lion",
      displayName: "Food Lion",
      mode: "flipp_regional" as const,
      shopperRanked: true,
      flippMerchantName: "Food Lion",
      weeklyAdAdapter: "food-lion-weekly-ad",
    },
    {
      chainId: "walmart",
      displayName: "Walmart",
      mode: "flipp_regional" as const,
      shopperRanked: false,
      flippMerchantName: "Walmart",
      weeklyAdAdapter: "walmart-weekly-ad",
    },
  ];

  it("marks same, different, and missing against the anchor flyer", async () => {
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains,
      stores: [],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: flippFetchers({
        "23005": [flyer(10, "Food Lion"), flyer(80, "Walmart")],
        "23111": [],
        "23220": [flyer(11, "Food Lion", "2026-12-10", "2026-12-16")],
      }),
    });

    const food = result.rows.filter((row) => row.chainId === "food-lion");
    expect(food.map((row) => [row.zipCode, row.match])).toEqual([
      ["23005", "same"],
      ["23111", "missing"],
      ["23220", "different"],
    ]);
    expect(result.summary).toContain("Food Lion 1/3 ZIPs match");
    expect(result.requestCount).toBe(3);
  });

  it("says when a parked chain has a flyer in any ZIP", async () => {
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains,
      stores: [],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: flippFetchers({
        "23005": [flyer(10, "Food Lion")],
        "23111": [flyer(10, "Food Lion"), flyer(80, "Walmart")],
        "23220": [flyer(10, "Food Lion")],
      }),
    });
    expect(result.parkedFlyerLines).toEqual([
      "Walmart: a flyer is listed for at least one active ZIP.",
    ]);
  });

  it("stops on HTTP 403 and does not call the remaining ZIPs", async () => {
    const seen: string[] = [];
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: chains.slice(0, 1),
      stores: [],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: {
        listFlyers: async (zipCode) => {
          seen.push(zipCode);
          if (zipCode === "23111") {
            return { kind: "stop", status: 403 };
          }
          return { kind: "flyers", flyers: [flyer(10, "Food Lion")] };
        },
        readStorePage: async () => ({ kind: "missing" }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(seen).toEqual(["23005", "23111"]);
    expect(result.stoppedStatus).toBe(403);
    expect(result.rows.find((row) => row.zipCode === "23220")?.match).toBe("unconfirmed");
    expect(result.summary).toContain("Stopped after HTTP 403.");
    expect(result.requestCount).toBe(2);
  });
});

describe("same-ad store pages and promotions", () => {
  it("groups Publix samples by ad identity and leaves the other store unconfirmed", async () => {
    const stores = [
      { id: "publix-a", chainId: "publix", zipCode: "23005", sourceStoreId: "1" },
      { id: "publix-b", chainId: "publix", zipCode: "23111", sourceStoreId: "2" },
      { id: "publix-c", chainId: "publix", zipCode: "23220", sourceStoreId: "3" },
      { id: "publix-d", chainId: "publix", zipCode: "23220", sourceStoreId: "4" },
    ];
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: [
        {
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          shopperRanked: true,
          flippMerchantName: "Publix",
          weeklyAdAdapter: "publix-weekly-ad",
        },
      ],
      stores,
      touchingByZip: new Map([
        ["23005", ["23111"]],
        ["23111", ["23005"]],
        ["23220", []],
      ]),
      samplePerGroup: 1,
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async (store) => ({
          kind: "ad",
          identity: store.zipCode === "23220" ? "hash-b" : "hash-a",
          validFrom: "2026-12-09",
          validThrough: "2026-12-15",
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    const byId = new Map(result.rows.map((row) => [row.storeId, row.match]));
    expect(byId.get("publix-a")).toBe("same");
    expect(byId.get("publix-c")).toBe("different");
    expect(result.rows.some((row) => row.match === "unconfirmed")).toBe(true);
    expect(result.summary).toContain("Publix 2 groups");
  });

  it("reports promotion overlap between stores", async () => {
    expect(
      promotionOverlapPercent(
        [
          { name: "Milk", price: 2 },
          { name: "Bread", price: 1 },
        ],
        [
          { name: "Milk", price: 2 },
          { name: "Eggs", price: 3 },
        ],
      ),
    ).toBe(33);

    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: [
        {
          chainId: "target",
          displayName: "Target",
          mode: "store_promotions",
          shopperRanked: true,
          flippMerchantName: null,
          weeklyAdAdapter: "target-weekly-ad",
        },
      ],
      stores: [
        { id: "target-a", chainId: "target", zipCode: "23005", sourceStoreId: "a" },
        { id: "target-b", chainId: "target", zipCode: "23111", sourceStoreId: "b" },
      ],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({ kind: "missing" }),
        readStorePromotions: async (store) => ({
          kind: "items",
          items:
            store.id === "target-a"
              ? [
                  { name: "Milk", price: 2 },
                  { name: "Bread", price: 1 },
                  { name: "Eggs", price: 3 },
                ]
              : [
                  { name: "Milk", price: 2 },
                  { name: "Bread", price: 4 },
                  { name: "Eggs", price: 3 },
                ],
        }),
      },
    });
    expect(result.summary).toContain("Target stores differ (67% overlap)");
  });
});

describe("same-ad politeness", () => {
  it("does not retry HTTP 403", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 403 }));
    const sleep = vi.fn(async () => {});
    const read = await readSameAdHttp({
      url: "https://example.test/flyers",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retries: 2,
      sleep,
    });
    expect(read).toEqual({ ok: false, stop: true, status: 403 });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it("retries HTTP 500 and then returns", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 500 }));
    const sleep = vi.fn(async () => {});
    const read = await readSameAdHttp({
      url: "https://example.test/flyers",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      retries: 1,
      backoffMs: 10,
      sleep,
    });
    expect(read.ok).toBe(false);
    if (!read.ok) {
      expect(read.stop).toBe(false);
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
  });
});

describe("ad week", () => {
  it("uses the Wednesday of the current business week", () => {
    const thursday = new Date("2026-12-10T15:00:00Z");
    expect(isChangeoverNight(thursday, "America/New_York")).toBe(false);
    expect(currentAdWeek(thursday, "America/New_York")).toBe("2026-12-09");
    const wednesday = new Date("2026-12-09T15:00:00Z");
    expect(isChangeoverNight(wednesday, "America/New_York")).toBe(true);
  });

  it("keeps touching ZIPs as a candidate group only", () => {
    expect(
      zipGroupsFromTouching(
        ["23005", "23111", "23220"],
        new Map([
          ["23005", ["23111"]],
          ["23111", ["23005"]],
        ]),
      ),
    ).toEqual([["23005", "23111"], ["23220"]]);
  });
});
