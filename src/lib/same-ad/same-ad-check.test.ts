import { describe, expect, it, vi } from "vitest";
import { readSameAdHttp } from "@/lib/same-ad/same-ad-http";
import {
  PAGE_DID_NOT_FULLY_LOAD,
  currentAdWeek,
  flyerCoveringAdWeek,
  isChangeoverNight,
  pageDidNotFullyLoad,
  promotionOverlapPercent,
  rotateStoresForSample,
  rotationChangeoverCount,
  storeWasFullyChecked,
  zipGroupsFromTouching,
} from "@/lib/same-ad/same-ad-group";
import {
  publixPageIsPartial,
  readStorePageWithRetries,
} from "@/lib/same-ad/same-ad-page-retry";
import type { PricedItem } from "@/lib/same-ad/same-ad-group";
import { sameAdMode } from "@/lib/same-ad/same-ad-mode";
import {
  formatSameAdRunLog,
  runSameAdCheck,
  type SameAdFetchers,
} from "@/lib/same-ad/same-ad-run";
import { collapseGroceryFileDuplicateStores } from "@/lib/grocery-file-same-chain-merge";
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
    readFlyerItems: async () => ({ kind: "items", items: [] }),
    readStorePage: async () => ({ kind: "missing" }),
    readStorePromotions: async () => ({ kind: "missing" }),
    ...extra,
  };
}

function chain(partial: {
  chainId: string;
  displayName: string;
  mode: "flipp_regional" | "store_page" | "store_promotions";
  shopperRanked?: boolean;
  flippMerchantName?: string | null;
  weeklyAdAdapter?: string | null;
}) {
  return {
    shopperRanked: true,
    flippMerchantName: null,
    weeklyAdAdapter: null,
    ...partial,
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
      fetchers: flippFetchers(
        {
          "23005": [flyer(10, "Food Lion"), flyer(80, "Walmart")],
          "23111": [],
          "23220": [flyer(11, "Food Lion", "2026-12-10", "2026-12-16")],
        },
        {
          readFlyerItems: async (flyerId) => ({
            kind: "items",
            items:
              flyerId === "11"
                ? [{ name: "Soap", price: 9 }]
                : [
                    { name: "Milk", price: 1 },
                    { name: "Bread", price: 2 },
                  ],
          }),
        },
      ),
    });

    const food = result.rows.filter((row) => row.chainId === "food-lion");
    expect(food.map((row) => [row.zipCode, row.match])).toEqual([
      ["23005", "same"],
      ["23111", "missing"],
      ["23220", "different"],
    ]);
    expect(food.find((row) => row.zipCode === "23220")?.detail).toBe("0% overlap");
    expect(result.summary).toContain(
      "Food Lion: 2 ad groups; same 1, different 1, missing 1, unconfirmed 0; 0 different id, same content",
    );
    expect(result.requestCount).toBe(5);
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

  it("says when a ranked Flipp chain listed no flyer for any active ZIP", async () => {
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: [
        {
          chainId: "walmart",
          displayName: "Walmart",
          mode: "flipp_regional",
          shopperRanked: true,
          flippMerchantName: "Walmart",
          weeklyAdAdapter: "walmart-weekly-ad",
        },
      ],
      stores: [],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: flippFetchers({
        "23005": [flyer(10, "Food Lion")],
        "23111": [flyer(10, "Food Lion")],
        "23220": [flyer(10, "Food Lion")],
      }),
    });
    expect(result.parkedFlyerLines).toEqual([
      "Walmart: Flipp listed no flyer for any active ZIP last night",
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
      samplePerRun: 4,
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async (store) => ({
          kind: "ad",
          items:
            store.zipCode === "23220"
              ? [{ name: "Steak", price: 8 }]
              : [
                  { name: "Milk", price: 2 },
                  { name: "Bread", price: 1 },
                ],
          validFrom: "2026-12-09",
          validThrough: "2026-12-15",
          fullyLoaded: true,
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    const byId = new Map(result.rows.map((row) => [row.storeId, row.match]));
    expect(byId.get("publix-a")).toBe("same");
    expect(byId.get("publix-c")).toBe("different");
    expect(result.rows.find((row) => row.storeId === "publix-a")?.detail).toBeNull();
    expect(result.rows.filter((row) => row.detail === "Skipped this week.")).toEqual([]);
    expect(result.summary).toContain("Publix: 2 ad groups");
    expect(result.summary).toContain("rotation:");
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
    expect(result.rows.find((row) => row.storeId === "target-b")?.match).toBe("different");
    expect(result.rows.find((row) => row.storeId === "target-b")?.detail).toBe("67% overlap");
    expect(result.summary).toContain(
      "Target: 2 ad groups; same 1, different 1, missing 0, unconfirmed 0; 0 different id, same content",
    );
  });
});

describe("same-ad evidence from the first live run", () => {
  const weekItems: PricedItem[] = Array.from({ length: 10 }, (_, index) => ({
    name: `Item ${index + 1}`,
    price: 1,
  }));
  const sameContent: PricedItem[] = weekItems.map((item, index) =>
    index === 9 ? { name: item.name, price: 2 } : item,
  );
  const otherContent: PricedItem[] = [
    { name: "Item 1", price: 1 },
    { name: "Item 2", price: 1 },
    ...Array.from({ length: 8 }, (_, index) => ({
      name: `Other ${index + 1}`,
      price: 4,
    })),
  ];

  it("ignores a later flyer and merges a different id when the items overlap", async () => {
    const aldiZips = ["23005", "23111", "23059", "28269", "22401"];
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: "23005",
      zipCodes: aldiZips,
      chains: [
        chain({
          chainId: "aldi",
          displayName: "Aldi",
          mode: "flipp_regional",
          flippMerchantName: "ALDI",
          weeklyAdAdapter: "aldi-weekly-ad",
        }),
      ],
      stores: [],
      touchingByZip: new Map(),
      overlapSamePercent: 90,
      zipState: new Map([
        ["23005", "VA"],
        ["23111", "VA"],
        ["23059", "VA"],
        ["28269", "NC"],
        ["22401", "VA"],
      ]),
      gapMs: 0,
      fetchers: flippFetchers(
        {
          "23005": [
            flyer(8235698, "ALDI", "2026-12-16", "2026-12-22"),
            flyer(8251856, "ALDI", "2026-12-09", "2026-12-15"),
          ],
          "23111": [flyer(8251856, "ALDI", "2026-12-09", "2026-12-15")],
          "23059": [flyer(8251855, "ALDI", "2026-12-09", "2026-12-15")],
          "28269": [flyer(8251861, "ALDI", "2026-12-09", "2026-12-15")],
          "22401": [flyer(8235698, "ALDI", "2026-12-16", "2026-12-22")],
        },
        {
          readFlyerItems: async (flyerId) => ({
            kind: "items",
            items:
              flyerId === "8251855"
                ? sameContent
                : flyerId === "8251861"
                  ? otherContent
                  : weekItems,
          }),
        },
      ),
    });

    const byZip = new Map(result.rows.map((row) => [row.zipCode, row]));
    expect(byZip.get("23005")).toMatchObject({
      match: "same",
      flyerKey: "8251856|2026-12-09|2026-12-15",
      validFrom: "2026-12-09",
      validThrough: "2026-12-15",
      groupKey: "content:8251856",
    });
    expect(byZip.get("23005")?.flyerKey).not.toContain("8235698");
    expect(byZip.get("23111")?.groupKey).toBe("content:8251856");
    expect(byZip.get("23059")).toMatchObject({
      match: "same",
      groupKey: "content:8251856",
      detail: "different flyer id, same content (90%)",
      overlapPercent: 90,
    });
    expect(byZip.get("28269")?.match).toBe("different");
    expect(byZip.get("28269")?.groupKey).toBe("content:8251861");
    expect(byZip.get("28269")?.detail).toContain("% overlap");
    expect(byZip.get("22401")?.match).toBe("missing");
    expect(result.summary).toContain("Aldi: 2 ad groups (1 NC, 1 VA)");
    expect(result.summary).toContain("1 different id, same content");
    const itemReads = 3;
    expect(result.requestCount).toBe(aldiZips.length + itemReads);
  });

  it("uses the nightly Publix store inside the anchor cluster and treats a half load as unconfirmed", async () => {
    const stores = [
      { id: "publix-1566", chainId: "publix", zipCode: "23005", sourceStoreId: "1566" },
      { id: "publix-1588", chainId: "publix", zipCode: "23111", sourceStoreId: "1588" },
      { id: "publix-1593", chainId: "publix", zipCode: "23059", sourceStoreId: "1593" },
      { id: "osm-way-577619756", chainId: "publix", zipCode: "28269", sourceStoreId: null },
    ];
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: "23005",
      zipCodes: ["23005", "23111", "23059", "28269"],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          flippMerchantName: "Publix",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map([
        ["23005", ["23111", "23059"]],
        ["23111", ["23005"]],
        ["23059", ["23005"]],
        ["28269", []],
      ]),
      samplePerGroup: 10,
      nightlyPublixStoreNumber: "1588",
      overlapSamePercent: 90,
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async (store) => {
          if (store.id === "publix-1593") {
            return {
              kind: "ad",
              items: [{ name: "Chicken", price: 5 }],
              validFrom: "2026-12-09",
              validThrough: "2026-12-15",
              fullyLoaded: false,
            };
          }
          return {
            kind: "ad",
            items:
              store.id === "osm-way-577619756"
                ? [{ name: "Cake", price: 9 }]
                : weekItems,
            validFrom: "2026-12-09",
            validThrough: "2026-12-15",
            fullyLoaded: true,
          };
        },
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });

    const byId = new Map(result.rows.map((row) => [row.storeId, row]));
    expect(byId.get("publix-1588")).toMatchObject({ match: "same", detail: null, zipCode: "23111" });
    expect(byId.get("publix-1566")?.match).toBe("same");
    expect(byId.get("publix-1566")?.groupKey).toBe("content:publix-1588");
    expect(byId.get("publix-1593")).toMatchObject({
      match: "unconfirmed",
      detail: PAGE_DID_NOT_FULLY_LOAD,
    });
    expect(byId.get("osm-way-577619756")?.match).toBe("different");
    expect(byId.get("osm-way-577619756")?.detail).not.toBeNull();
  });

  it("checks the Publix stores skipped last week before the ones already checked", async () => {
    const stores = ["publix-a", "publix-b", "publix-c", "publix-d"].map((id) => ({
      id,
      chainId: "publix",
      zipCode: "23005",
      sourceStoreId: id,
    }));
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map(),
      samplePerRun: 2,
      priorCheckedStoreIds: new Set(["publix-a", "publix-b"]),
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({
          kind: "ad",
          items: weekItems,
          validFrom: "2026-12-09",
          validThrough: "2026-12-15",
          fullyLoaded: true,
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    const checked = result.rows.filter((row) => row.detail !== "Skipped this week.").map((row) => row.storeId);
    expect(checked.sort()).toEqual(["publix-c", "publix-d"]);
    expect(result.summary).toContain("skipped publix-a, publix-b");
  });

  it("writes an unconfirmed Target row when the locator cannot resolve the store", async () => {
    const unresolved = "Locator could not resolve a Target store for ZIP 28269.";
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: [
        chain({
          chainId: "target",
          displayName: "Target",
          mode: "store_promotions",
          weeklyAdAdapter: "target-weekly-ad",
        }),
      ],
      stores: [
        { id: "target-a", chainId: "target", zipCode: "23005", sourceStoreId: "1968", latitude: 37.61, longitude: -77.35 },
        { id: "target-missing", chainId: "target", zipCode: "28269", sourceStoreId: null, latitude: 35.3, longitude: -80.8 },
      ],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({ kind: "missing" }),
        readStorePromotions: async (store) =>
          store.id === "target-missing"
            ? { kind: "unconfirmed", detail: unresolved }
            : { kind: "items", items: weekItems },
      },
    });
    expect(result.rows.find((row) => row.storeId === "target-missing")).toMatchObject({
      match: "unconfirmed",
      detail: unresolved,
    });
    expect(result.summary).toContain("Target:");
    expect(result.summary).toContain("unconfirmed 1");
  });

  it("still writes a Target row when no Target store was admitted", async () => {
    const result = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: zips,
      chains: [
        chain({
          chainId: "target",
          displayName: "Target",
          mode: "store_promotions",
          weeklyAdAdapter: "target-weekly-ad",
        }),
      ],
      stores: [],
      touchingByZip: new Map(),
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({ kind: "missing" }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(result.rows).toEqual([
      expect.objectContaining({
        chainId: "target",
        match: "unconfirmed",
        detail: "No admitted stores to resolve.",
      }),
    ]);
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

  it("keeps a flyer that starts next week out of this ad week", () => {
    expect(
      flyerCoveringAdWeek(
        [
          { flyerId: "8235698", validFrom: "2026-12-16", validThrough: "2026-12-22" },
          { flyerId: "8251856", validFrom: "2026-12-09T00:00:00", validThrough: "2026-12-15T23:59:59" },
        ],
        "2026-12-09",
      ),
    ).toEqual({
      flyerId: "8251856",
      validFrom: "2026-12-09",
      validThrough: "2026-12-15",
    });
    expect(
      flyerCoveringAdWeek(
        [{ flyerId: "8235698", validFrom: "2026-12-16", validThrough: "2026-12-22" }],
        "2026-12-09",
      ),
    ).toBeNull();
  });

  it("treats a max-wait or a section with no cards as an unfinished page", () => {
    expect(pageDidNotFullyLoad([{ stop: "max-wait", cards: 12 }])).toBe(true);
    expect(pageDidNotFullyLoad([{ stop: "stable", cards: 0 }])).toBe(true);
    expect(pageDidNotFullyLoad([{ stop: "stable", cards: 40 }])).toBe(false);
    expect(pageDidNotFullyLoad([])).toBe(false);
  });

  const rotationItems: PricedItem[] = Array.from({ length: 10 }, (_, index) => ({
    name: `Item ${index + 1}`,
    price: 1,
  }));

  it("rotates toward stores that were not checked last week", () => {
    const stores = ["publix-a", "publix-b", "publix-c"].map((id) => ({ id }));
    const rotated = rotateStoresForSample(stores, 2, new Set(["publix-a", "publix-b"]), "publix-a");
    expect(rotated.picked.map((store) => store.id)).toEqual(["publix-a", "publix-c"]);
    expect(rotated.skipped.map((store) => store.id)).toEqual(["publix-b"]);
  });

  it("covers every in-scope store within N changeovers, including a timeout", async () => {
    const stores = Array.from({ length: 11 }, (_, index) => ({
      id: `publix-${String(index + 1).padStart(2, "0")}`,
      chainId: "publix",
      zipCode: "23005",
      sourceStoreId: String(index + 1),
    }));
    const samplePerRun = 3;
    const changeovers = rotationChangeoverCount(stores.length, samplePerRun);
    expect(changeovers).toBe(4);
    const history: { storeId: string; adWeek: string; match: string; detail: string | null }[] = [];
    const fullyChecked = new Set<string>();
    let timeoutOnce = true;
    for (let step = 0; step < changeovers; step += 1) {
      const adWeek = `2026-11-${String(4 + step * 7).padStart(2, "0")}`;
      const result = await runSameAdCheck({
        adWeek,
        anchorZip: anchor,
        zipCodes: [anchor],
        chains: [
          chain({
            chainId: "publix",
            displayName: "Publix",
            mode: "store_page",
            weeklyAdAdapter: "publix-weekly-ad",
          }),
        ],
        stores,
        touchingByZip: new Map(),
        samplePerRun,
        history,
        gapMs: 0,
        fetchers: {
          listFlyers: async () => ({ kind: "flyers", flyers: [] }),
          readStorePage: async (store) => {
            if (timeoutOnce && store.id === "publix-01") {
              timeoutOnce = false;
              return {
                kind: "ad",
                items: rotationItems,
                validFrom: adWeek,
                validThrough: adWeek,
                fullyLoaded: false,
              };
            }
            return {
              kind: "ad",
              items: rotationItems,
              validFrom: adWeek,
              validThrough: adWeek,
              fullyLoaded: true,
            };
          },
          readStorePromotions: async () => ({ kind: "missing" }),
        },
      });
      for (const row of result.rows) {
        history.push({
          storeId: row.storeId,
          adWeek,
          match: row.match,
          detail: row.detail,
        });
        if (storeWasFullyChecked(row.match, row.detail)) {
          fullyChecked.add(row.storeId);
        }
      }
    }
    expect([...fullyChecked].sort()).toEqual(stores.map((store) => store.id));
  });

  it("keeps a partial page unconfirmed and puts that store first next run", async () => {
    const stores = ["publix-a", "publix-b", "publix-c"].map((id) => ({
      id,
      chainId: "publix",
      zipCode: "23005",
      sourceStoreId: id,
    }));
    const first = await runSameAdCheck({
      adWeek: "2026-12-09",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map(),
      samplePerRun: 2,
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async (store) => ({
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-09",
          validThrough: "2026-12-15",
          fullyLoaded: store.id !== "publix-a",
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(first.rows.find((row) => row.storeId === "publix-a")).toMatchObject({
      match: "unconfirmed",
      detail: PAGE_DID_NOT_FULLY_LOAD,
    });
    expect(first.rows.find((row) => row.storeId === "publix-a")?.match).not.toBe("same");

    const second = await runSameAdCheck({
      adWeek: "2026-12-16",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map(),
      samplePerRun: 2,
      history: first.rows.map((row) => ({
        storeId: row.storeId,
        adWeek: "2026-12-09",
        match: row.match,
        detail: row.detail,
      })),
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-16",
          validThrough: "2026-12-22",
          fullyLoaded: true,
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    const checked = second.rows
      .filter((row) => row.detail !== "Skipped this week.")
      .map((row) => row.storeId);
    expect(checked[0]).toBe("publix-a");
  });

  it("retries a partial page and never treats the leftover partial as same", async () => {
    let reads = 0;
    const result = await readStorePageWithRetries({
      retryLimit: 2,
      budgetMs: 45_000,
      read: async () => {
        reads += 1;
        return {
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-09",
          validThrough: "2026-12-15",
          fullyLoaded: reads > 1,
        };
      },
    });
    expect(reads).toBe(2);
    expect(result).toMatchObject({ kind: "ad", fullyLoaded: true });
    expect(publixPageIsPartial([{ stop: "max-wait", cards: 4 }])).toBe(true);
    expect(publixPageIsPartial([])).toBe(true);
    expect(storeWasFullyChecked("same", PAGE_DID_NOT_FULLY_LOAD)).toBe(false);
  });

  it("prints the morning rotation line and marks an overdue store", async () => {
    const stores = ["publix-a", "publix-b", "publix-c"].map((id) => ({
      id,
      chainId: "publix",
      zipCode: "23005",
      sourceStoreId: id,
    }));
    const result = await runSameAdCheck({
      adWeek: "2026-12-23",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map(),
      samplePerRun: 1,
      history: [
        {
          storeId: "publix-a",
          adWeek: "2026-12-02",
          match: "same",
          detail: null,
        },
        {
          storeId: "publix-a",
          adWeek: "2026-12-09",
          match: "same",
          detail: null,
        },
        {
          storeId: "publix-a",
          adWeek: "2026-12-16",
          match: "same",
          detail: null,
        },
        {
          storeId: "publix-b",
          adWeek: "2026-12-02",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
        {
          storeId: "publix-b",
          adWeek: "2026-12-09",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
        {
          storeId: "publix-b",
          adWeek: "2026-12-16",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
        {
          storeId: "publix-c",
          adWeek: "2026-12-02",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
        {
          storeId: "publix-c",
          adWeek: "2026-12-09",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
        {
          storeId: "publix-c",
          adWeek: "2026-12-16",
          match: "unconfirmed",
          detail: "Skipped this week.",
        },
      ],
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-23",
          validThrough: "2026-12-29",
          fullyLoaded: true,
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(result.summary).toContain(
      "rotation: 2 of 3 stores checked in the last 3 changeovers",
    );
    expect(result.summary).toContain("rotation overdue");
  });

  it("says rotation starting on the first changeovers after rotation began", async () => {
    const stores = ["publix-a", "publix-b", "publix-c"].map((id) => ({
      id,
      chainId: "publix",
      zipCode: "23005",
      sourceStoreId: id,
    }));
    const result = await runSameAdCheck({
      adWeek: "2026-12-23",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores,
      touchingByZip: new Map(),
      samplePerRun: 1,
      rotationStartedOn: "2026-12-23",
      history: [
        {
          storeId: "publix-a",
          adWeek: "2026-11-04",
          match: "same",
          detail: null,
        },
        {
          storeId: "publix-b",
          adWeek: "2026-11-11",
          match: "same",
          detail: null,
        },
        {
          storeId: "publix-c",
          adWeek: "2026-11-18",
          match: "same",
          detail: null,
        },
      ],
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-23",
          validThrough: "2026-12-29",
          fullyLoaded: true,
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(result.summary).toContain("rotation starting");
    expect(result.summary).not.toContain("rotation overdue");
  });

  it("logs why each sampled store stayed unconfirmed", async () => {
    const result = await runSameAdCheck({
      adWeek: "2026-12-23",
      anchorZip: anchor,
      zipCodes: [anchor],
      chains: [
        chain({
          chainId: "publix",
          displayName: "Publix",
          mode: "store_page",
          weeklyAdAdapter: "publix-weekly-ad",
        }),
      ],
      stores: [
        {
          id: "publix-a",
          chainId: "publix",
          zipCode: "23005",
          sourceStoreId: "1",
        },
      ],
      touchingByZip: new Map(),
      samplePerRun: 1,
      pageRetryBudgetMs: 45000,
      gapMs: 0,
      fetchers: {
        listFlyers: async () => ({ kind: "flyers", flyers: [] }),
        readStorePage: async () => ({
          kind: "ad",
          items: rotationItems,
          validFrom: "2026-12-23",
          validThrough: "2026-12-29",
          fullyLoaded: false,
          pageRead: {
            attempts: 3,
            sectionsLoaded: 2,
            sectionsTimedOut: 1,
            elapsedMs: 12000,
            budgetMs: 45000,
          },
        }),
        readStorePromotions: async () => ({ kind: "missing" }),
      },
    });
    expect(result.sampleLogLines).toEqual([
      "[same-ad] publix-a: attempts 3; sections loaded 2, timed out 1; 12000 of 45000 ms; page did not fully load",
    ]);
    expect(formatSameAdRunLog(result).join("\n")).toContain(
      "[same-ad] publix-a: attempts 3",
    );
  });

  it("treats a grocery-file Publix way as the locator store", () => {
    const kept = collapseGroceryFileDuplicateStores(
      [
        {
          id: "publix-1566",
          name: "Publix",
          latitude: 37.61,
          longitude: -77.33,
          sourceName: "publix-store-locator",
        },
        {
          id: "osm-way-577619756",
          name: "Publix",
          latitude: 37.6102,
          longitude: -77.3301,
          sourceName: "osm-grocery-file",
        },
      ],
      [
        {
          chainId: "publix",
          idPrefixes: ["publix-"],
          nameFragments: ["publix"],
          creatorSourceNames: ["publix-store-locator", "publix-weekly-ad-scrape"],
        },
      ],
    );
    expect(kept.map((store) => store.id)).toEqual(["publix-1566"]);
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
