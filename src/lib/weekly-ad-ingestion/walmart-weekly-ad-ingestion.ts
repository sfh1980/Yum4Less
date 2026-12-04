import { loadChainMembership } from "@/lib/chain-membership-repository";
import { saleStrategySkipsRetailerPage } from "@/lib/chain-membership";
import {
  emptyFlippWeeklyAdDiagnostics,
  formatFlippWeeklyAdDetail,
  resolveFlippWeeklyAdOffersForChain,
  type FlippWeeklyAdDiagnostics,
} from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-resolver";
import {
  buildNoFlyerIngestionResult,
  weeklyAdHarvestIsNoFlyer,
} from "@/lib/weekly-ad-ingestion/weekly-ad-harvest-gap";
import { getWeeklyAdChainConfig } from "@/lib/weekly-ad-ingestion/weekly-ad-chain-config";
import { captureWeeklyAdArtifacts } from "@/lib/weekly-ad-ingestion/weekly-ad-capture";
import { buildWeeklyAdFixtureResult } from "@/lib/weekly-ad-ingestion/weekly-ad-fixture-ingest";
import {
  matchWeeklyAdOffers,
  weeklyAdMatchFieldsFromIngest,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-matching";
import { parseWalmartWeeklyAd } from "@/lib/weekly-ad-ingestion/parse-walmart-weekly-ad";
import {
  fetchWalmartWeeklyAdPage,
  formatWalmartPageDetail,
  type WalmartWeeklyAdPageReport,
} from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-fetcher";
import { buildWalmartWeeklyAdUrl } from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-url";
import type {
  WeeklyAdIngestionClient,
  WeeklyAdIngestionInput,
  WeeklyAdIngestionResult,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";

const FIXTURE_FILE_NAME = "walmart-weekly-ad-sample.html";
const WALMART_FLIPP_MERCHANT = "Walmart";
const WALMART_BLOCKED_NOTE =
  " Walmart weekly-ad pages often block automated access (captcha/WAF).";

function walmartPageAccessBlocked(report: WalmartWeeklyAdPageReport | undefined): boolean {
  if (!report) {
    return false;
  }
  return report.blockedPage || report.httpStatus === 403 || report.httpStatus === 429;
}

function formatWalmartFailureDetail(input: {
  diagnostics: FlippWeeklyAdDiagnostics;
  page?: WalmartWeeklyAdPageReport;
  parsedOffers: number;
  skipRetailerPage?: boolean;
}): string {
  const pageText = input.skipRetailerPage
    ? "page: skipped (Flipp only)"
    : input.page
      ? formatWalmartPageDetail(input.page)
      : "page: not tried";
  return `${formatFlippWeeklyAdDetail(input.diagnostics)}; ${pageText}; parsed ${input.parsedOffers}; grace=no (needs flippEmpty AND pageNoAd)`;
}

export function createWalmartWeeklyAdIngestionClient(): WeeklyAdIngestionClient {
  const config = getWeeklyAdChainConfig("walmart");

  return {
    chain: "walmart",
    label: config?.label ?? "Walmart weekly ad ingestion",
    configured: true,
    researchTargets: config?.researchTargets ?? [buildWalmartWeeklyAdUrl()],
    ingestWeeklyAd: ingestWalmartWeeklyAd,
  };
}

async function ingestWalmartWeeklyAd(
  input: WeeklyAdIngestionInput,
): Promise<WeeklyAdIngestionResult> {
  const config = getWeeklyAdChainConfig("walmart");
  const fetchedAt = new Date().toISOString();
  const label = config?.label ?? "Walmart weekly ad ingestion";
  const termsNote =
    config?.termsNote ??
    "Walmart weekly-ad prices are directional until verified in store.";
  const sourceUrl = buildWalmartWeeklyAdUrl({
    storeId: process.env.WALMART_STORE_ID?.trim(),
  });

  if (process.env.YUM4LESS_WEEKLY_AD_FIXTURE === "1") {
    return buildWeeklyAdFixtureResult({
      chain: "walmart",
      fixtureFileName: FIXTURE_FILE_NAME,
      sourceUrl,
      label,
      fetchedAt,
      termsNote,
      ingestionInput: input,
    });
  }

  let flippDiagnostics: FlippWeeklyAdDiagnostics | undefined;
  let pageReport: WalmartWeeklyAdPageReport | undefined;
  let parsedOffers = 0;
  const membership = await loadChainMembership();
  const skipRetailerPage = saleStrategySkipsRetailerPage(
    membership.saleDiscoveryStrategyByChainId?.walmart,
  );

  try {
    const flippResult = await resolveFlippWeeklyAdOffersForChain({
      chain: "walmart",
      zipCode: input.zipCode,
      merchantName: WALMART_FLIPP_MERCHANT,
      trackedIngredientIds: input.trackedIngredientIds,
      catalogIngredients: input.catalogIngredients,
      extraSearchTermsByIngredientId: input.extraSearchTermsByIngredientId,
    });
    flippDiagnostics =
      flippResult.diagnostics ??
      emptyFlippWeeklyAdDiagnostics({ noCurrentFlyer: flippResult.noCurrentFlyer });
    let rawOffers = flippResult.rawOffers;
    let retrievalLabel = flippResult.retrievalLabel;
    let provenance: WeeklyAdIngestionResult["provenance"] = "weekly-ad-partner-feed";
    let fallbackUsed = true;
    let captureHtml = "";
    let captureNetworkJsonBodies: string[] | undefined;

    // Flipp first. The retailer page runs only when the registry strategy is not
    // the parked Flipp-only value. Walmart keeps its own page fetcher/parser.
    if (rawOffers.length === 0 && !skipRetailerPage) {
      try {
        const pageFetch = await fetchWalmartWeeklyAdPage({ url: sourceUrl });
        pageReport = pageFetch.report;
        captureHtml = pageFetch.html;
        captureNetworkJsonBodies = pageFetch.networkJsonBodies;
        rawOffers = parseWalmartWeeklyAd({
          html: pageFetch.html,
          networkJsonBodies: pageFetch.networkJsonBodies,
        });
        parsedOffers = rawOffers.length;
        retrievalLabel = `${pageFetch.method} scrape`;
        provenance =
          pageFetch.method === "browser" ? "weekly-ad-scrape" : "weekly-ad-partner-feed";
        fallbackUsed = pageFetch.method === "browser";

        if (rawOffers.length === 0 && pageFetch.html) {
          captureWeeklyAdArtifacts({
            chain: "walmart",
            zipCode: input.zipCode,
            sourceUrl,
            html: pageFetch.html,
            networkJsonBodies: pageFetch.networkJsonBodies,
            errorMessage:
              "Walmart browser/HTTP scrape returned HTML but no parseable weekly-ad offers.",
          });
        }
      } catch (scrapeError) {
        if (rawOffers.length === 0) {
          throw scrapeError;
        }
      }
    }

    if (rawOffers.length === 0) {
      if (
        weeklyAdHarvestIsNoFlyer({
          flippNoCurrentFlyer: flippResult.noCurrentFlyer,
          pageHtml: captureHtml,
        })
      ) {
        return buildNoFlyerIngestionResult({
          chain: "walmart",
          label,
          provenance: "weekly-ad-partner-feed",
          fallbackUsed: true,
          fetchedAt,
          termsNote,
          zipCode: input.zipCode,
        });
      }
      const blockedNote =
        !skipRetailerPage && walmartPageAccessBlocked(pageReport) ? WALMART_BLOCKED_NOTE : "";
      captureWeeklyAdArtifacts({
        chain: "walmart",
        zipCode: input.zipCode,
        sourceUrl,
        html: captureHtml,
        networkJsonBodies: captureNetworkJsonBodies,
        errorMessage: skipRetailerPage
          ? "Walmart Flipp lookup returned no parseable weekly-ad offers. The retailer page was not requested."
          : `Walmart Flipp lookup and direct page scrape returned no parseable weekly-ad offers.${blockedNote}`,
      });

      return {
        chain: "walmart",
        label,
        status: "error",
        provenance: "weekly-ad-partner-feed",
        retrievalMode: "live",
        configured: true,
        fallbackUsed: true,
        offers: [],
        message: skipRetailerPage
          ? `${label} could not load Walmart weekly-ad offers for ZIP ${input.zipCode} via Flipp syndicated feed. The retailer page was not requested.`
          : `${label} could not load Walmart weekly-ad offers for ZIP ${input.zipCode} via Flipp syndicated feed or direct page scrape.${blockedNote}`,
        failureDetail: formatWalmartFailureDetail({
          diagnostics: flippDiagnostics,
          page: pageReport,
          parsedOffers,
          skipRetailerPage,
        }),
        fetchedAt,
        termsNote,
      };
    }

    const offers = matchWeeklyAdOffers({
      chain: "walmart",
      storeId: input.storeId,
      sourceUrl,
      observedAt: fetchedAt,
      rawOffers,
      ...weeklyAdMatchFieldsFromIngest(input),
    });
    const matchedCount = offers.filter((offer) => offer.ingredientId).length;

    return {
      chain: "walmart",
      label,
      status: "live",
      provenance,
      retrievalMode: "live",
      configured: true,
      fallbackUsed,
      offers,
      message: `Parsed Walmart weekly-ad run via ${retrievalLabel} extracted ${rawOffers.length} offer(s) for ${input.storeName}; ${matchedCount} matched tracked dinner ingredients.`,
      fetchedAt,
      termsNote,
    };
  } catch (error) {
    captureWeeklyAdArtifacts({
      chain: "walmart",
      zipCode: input.zipCode,
      sourceUrl,
      html: "",
      errorMessage: error instanceof Error ? error.message : "unknown fetch error",
    });

    const blockedHint =
      error instanceof Error && /\b(403|captcha|WAF|robot)\b/i.test(error.message)
        ? " Flipp syndicated feed also returned no offers."
        : "";

    return {
      chain: "walmart",
      label,
      status: "error",
      provenance: "weekly-ad-partner-feed",
      retrievalMode: "none",
      configured: true,
      fallbackUsed: true,
      offers: [],
      message:
        error instanceof Error
          ? `${label} fetch failed: ${error.message}${blockedHint}`
          : `${label} fetch failed with an unknown error.`,
      ...(flippDiagnostics
        ? {
            failureDetail: formatWalmartFailureDetail({
              diagnostics: flippDiagnostics,
              page: pageReport,
              parsedOffers,
              skipRetailerPage,
            }),
          }
        : {}),
      fetchedAt,
      termsNote,
    };
  }
}
