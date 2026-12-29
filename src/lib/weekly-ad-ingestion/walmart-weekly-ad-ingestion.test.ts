import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_CHAIN_MEMBERSHIP } from "@/lib/chain-membership";
import { loadChainMembership } from "@/lib/chain-membership-repository";
import { createWalmartWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-ingestion";

vi.mock("@/lib/chain-membership-repository", () => ({
  loadChainMembership: vi.fn(),
}));
import {
  emptyFlippWeeklyAdDiagnostics,
  type FlippWeeklyAdDiagnostics,
} from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-resolver";
import * as flippResolver from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-resolver";
import * as walmartFetcher from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-fetcher";
import type { WalmartWeeklyAdPageReport } from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-fetcher";

function flippDiagnostics(
  overrides: Partial<FlippWeeklyAdDiagnostics> = {},
): FlippWeeklyAdDiagnostics {
  return { ...emptyFlippWeeklyAdDiagnostics(), ...overrides };
}

function pageReport(
  overrides: Partial<WalmartWeeklyAdPageReport> = {},
): WalmartWeeklyAdPageReport {
  return {
    browserTried: true,
    browserFailed: false,
    waitSelectorMatched: true,
    httpTried: false,
    httpFailed: false,
    htmlLength: 0,
    blockedPage: false,
    showedNoAd: false,
    networkJsonBodyCount: 0,
    ...overrides,
  };
}

const originalFixtureFlag = process.env.YUM4LESS_WEEKLY_AD_FIXTURE;

function rankWalmart() {
  vi.mocked(loadChainMembership).mockResolvedValue({
    ...FIXTURE_CHAIN_MEMBERSHIP,
    shopperRankedChainIds: [...FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds, "walmart"],
  });
}

function parkWalmart() {
  vi.mocked(loadChainMembership).mockResolvedValue({
    ...FIXTURE_CHAIN_MEMBERSHIP,
    shopperRankedChainIds: FIXTURE_CHAIN_MEMBERSHIP.shopperRankedChainIds.filter(
      (chainId) => chainId !== "walmart",
    ),
  });
}

describe("walmart weekly ad ingestion", () => {
  beforeEach(() => {
    delete process.env.YUM4LESS_WEEKLY_AD_FIXTURE;
    vi.mocked(loadChainMembership).mockResolvedValue(FIXTURE_CHAIN_MEMBERSHIP);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalFixtureFlag === undefined) {
      delete process.env.YUM4LESS_WEEKLY_AD_FIXTURE;
    } else {
      process.env.YUM4LESS_WEEKLY_AD_FIXTURE = originalFixtureFlag;
    }
  });

  it("uses fixture HTML when YUM4LESS_WEEKLY_AD_FIXTURE is set", async () => {
    process.env.YUM4LESS_WEEKLY_AD_FIXTURE = "1";
    const flippSpy = vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain");

    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23111",
      trackedIngredientIds: ["bananas", "peanut-butter"],
    });

    expect(flippSpy).not.toHaveBeenCalled();
    expect(result.status).toBe("cached");
  });

  it("skips walmart.com scrape when Flipp returns offers", async () => {
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: false,
      rawOffers: [
        {
          productName: "Fresh Bananas",
          price: 0.49,
          saleLabel: "Directional — weekly ad syndicated feed",
        },
        {
          productName: "Great Value Peanut Butter",
          price: 2.98,
        },
      ],
    });
    const pageSpy = vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage");

    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23111",
      trackedIngredientIds: ["bananas"],
    });

    expect(pageSpy).not.toHaveBeenCalled();
    expect(result.status).toBe("live");
    expect(result.provenance).toBe("weekly-ad-partner-feed");
    expect(result.message).toContain("Flipp syndicated weekly-ad feed");
    expect(result.failureDetail).toBeUndefined();
    expect(result.message).toContain("extracted 2 offer(s)");
  });

  it("tries the Walmart page when Flipp is empty and Walmart is shopper-ranked", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: false,
      rawOffers: [],
    });
    const pageSpy = vi
      .spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage")
      .mockResolvedValue({
        html: `<script id="weekly-ad-offers-data">[{"productName":"Great Value Bread","price":1.28}]</script>`,
        method: "browser" as const,
        networkJsonBodies: [],
        waitSelectorMatched: true,
        attempts: 1,
        report: pageReport({ htmlLength: 80, networkJsonBodyCount: 0 }),
      });

    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23111",
      trackedIngredientIds: ["bread"],
    });

    expect(pageSpy).toHaveBeenCalledOnce();
    expect(result.status).toBe("live");
    expect(result.provenance).toBe("weekly-ad-scrape");
    expect(result.message).toContain("browser scrape");
  });

  it("reports captcha/WAF when Flipp and scrape both fail", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: true,
      rawOffers: [],
    });
    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockRejectedValue(
      new Error("Robot or human? captcha"),
    );

    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23111",
      trackedIngredientIds: ["bananas"],
    });

    expect(result.status).toBe("error");
    expect(result.message).toContain("captcha");
    expect(result.message).toContain("Flipp syndicated feed also returned no offers");
    expect(result.noFlyer).not.toBe(true);
  });

  it("records no flyer when Flipp proved none and the page loaded without an ad", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: true,
      rawOffers: [],
    });
    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockResolvedValue({
      html: "<!doctype html><html><body><p>No weekly ad this week.</p></body></html>",
      method: "http",
      networkJsonBodies: [],
      waitSelectorMatched: false,
      attempts: 1,
      report: pageReport({
        browserTried: false,
        httpTried: true,
        httpStatus: 200,
        htmlLength: 68,
        showedNoAd: true,
      }),
    });

    const client = createWalmartWeeklyAdIngestionClient();
    const result = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });

    expect(result.status).toBe("live");
    expect(result.noFlyer).toBe(true);
    expect(result.offers).toEqual([]);
    expect(result.message).toContain("no current or upcoming flyer");
    expect(result.message).not.toContain("could not load");
    expect(result.failureDetail).toBeUndefined();
  });

  it("stays an error when the page is empty or blocked even if Flipp had no flyer", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: true,
      rawOffers: [],
    });
    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockResolvedValue({
      html: "",
      method: "http",
      networkJsonBodies: [],
      waitSelectorMatched: false,
      attempts: 1,
      browserFailed: true,
      report: pageReport({
        browserFailed: true,
        browserError: "timeout",
        waitSelectorMatched: false,
        httpTried: true,
        httpFailed: true,
        htmlLength: 0,
      }),
    });

    const client = createWalmartWeeklyAdIngestionClient();
    const emptyPage = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });
    expect(emptyPage.status).toBe("error");
    expect(emptyPage.noFlyer).not.toBe(true);
    expect(emptyPage.message).toContain("could not load");

    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockResolvedValue({
      html: "<!doctype html><html><body>Robot or human? captcha</body></html>",
      method: "browser",
      networkJsonBodies: [],
      waitSelectorMatched: false,
      attempts: 1,
      report: pageReport({
        browserFailed: false,
        waitSelectorMatched: false,
        htmlLength: 62,
        blockedPage: true,
      }),
    });
    const blocked = await client.ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });
    expect(blocked.status).toBe("error");
    expect(blocked.noFlyer).not.toBe(true);
  });

  it("logs why Flipp had no Walmart items when the page also failed", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed + ingredient searches",
      noCurrentFlyer: false,
      rawOffers: [],
      diagnostics: flippDiagnostics({
        merchantItemsTotal: 412,
        merchantItemsForMerchant: 0,
        merchantNamesSeen: ["Target", "Lidl"],
        merchantProvedEmpty: true,
        flyersTotal: 31,
        flyersForMerchant: 0,
        flyersSelected: 0,
        ingredientSearchesTried: 30,
        ingredientSearchesFailed: 0,
        ingredientItemsKept: 0,
        provedEmpty: false,
        requestFailed: false,
      }),
    });
    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockResolvedValue({
      html: "",
      method: "http",
      networkJsonBodies: [],
      waitSelectorMatched: false,
      attempts: 3,
      browserFailed: true,
      report: pageReport({
        browserTried: true,
        browserFailed: true,
        browserError: "timeout",
        waitSelectorMatched: false,
        httpTried: true,
        httpFailed: true,
        htmlLength: 0,
        blockedPage: false,
        showedNoAd: false,
        networkJsonBodyCount: 0,
      }),
    });

    const result = await createWalmartWeeklyAdIngestionClient().ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });

    expect(result.status).toBe("error");
    expect(result.noFlyer).not.toBe(true);
    expect(result.message).toBe(
      "Walmart weekly ad ingestion could not load Walmart weekly-ad offers for ZIP 23005 via Flipp syndicated feed or direct page scrape.",
    );
    expect(result.failureDetail).toBe(
      "flipp: merchant 0/412 items (seen: Target, Lidl), flyers 0/31 selected 0, lookups 0 tried 0 failed, ingredient searches 30 tried 0 failed 0 kept; page: browser failed (timeout), http failed, html 0 chars, blocked=no, showedNoAd=no; parsed 0; grace=no (needs flippEmpty AND pageNoAd)",
    );
  });

  it("skips walmart.com when Walmart is not shopper-ranked", async () => {
    parkWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: true,
      rawOffers: [],
      diagnostics: flippDiagnostics({
        merchantItemsTotal: 0,
        merchantItemsForMerchant: 0,
        flyersTotal: 53,
        flyersForMerchant: 0,
        ingredientSearchesTried: 30,
        ingredientSearchesFailed: 0,
        ingredientItemsKept: 0,
        provedEmpty: true,
      }),
    });
    const pageSpy = vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage");

    const result = await createWalmartWeeklyAdIngestionClient().ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });

    expect(pageSpy).not.toHaveBeenCalled();
    expect(result.status).toBe("error");
    expect(result.noFlyer).not.toBe(true);
    expect(result.message).toContain("retailer page was not requested");
    expect(result.failureDetail).toContain("page: skipped (Flipp only)");
    expect(result.failureDetail).toContain("grace=no (needs flippEmpty AND pageNoAd)");
  });

  it("adds the blocked note when the page report is an HTTP 403 block page", async () => {
    rankWalmart();
    vi.spyOn(flippResolver, "resolveFlippWeeklyAdOffersForChain").mockResolvedValue({
      retrievalLabel: "Flipp syndicated weekly-ad feed",
      noCurrentFlyer: false,
      rawOffers: [],
      diagnostics: flippDiagnostics({ merchantRequestFailed: false }),
    });
    vi.spyOn(walmartFetcher, "fetchWalmartWeeklyAdPage").mockResolvedValue({
      html: "",
      method: "http",
      networkJsonBodies: [],
      waitSelectorMatched: false,
      attempts: 3,
      browserFailed: true,
      report: pageReport({
        browserTried: true,
        browserFailed: true,
        browserError: "timeout",
        waitSelectorMatched: false,
        httpTried: true,
        httpFailed: true,
        httpStatus: 403,
        htmlLength: 0,
        blockedPage: true,
        showedNoAd: false,
      }),
    });

    const result = await createWalmartWeeklyAdIngestionClient().ingestWeeklyAd({
      chain: "walmart",
      storeId: "walmart-mechanicsville",
      storeName: "Walmart",
      zipCode: "23005",
      trackedIngredientIds: ["bananas"],
    });

    expect(result.status).toBe("error");
    expect(result.message).toContain(
      "could not load Walmart weekly-ad offers for ZIP 23005 via Flipp syndicated feed or direct page scrape.",
    );
    expect(result.message).toContain(
      "Walmart weekly-ad pages often block automated access (captcha/WAF).",
    );
    expect(result.failureDetail).toContain("http 403");
    expect(result.failureDetail).toContain("blocked=yes");
    expect(result.failureDetail).toContain("html 0 chars");
    expect(result.failureDetail).toContain("grace=no (needs flippEmpty AND pageNoAd)");
  });
});
