import type { CatalogIngredient } from "@/lib/ingredient-category";
import { INTERNAL_CATALOG_INGREDIENTS } from "@/lib/internal-catalog";
import {
  mergeWeeklyAdRawOffers,
  readFlippMerchantFlyers,
  readFlippMerchantSearch,
  readFlippSupplementalSearches,
  type FlippWeeklyAdMerchantName,
} from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import { getWeeklyAdIngredientSearchTerms } from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-search-terms";
import { matchWeeklyAdOffers } from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-matching";
import type { WeeklyAdRawOffer } from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";

/** Cap per-chain Flipp ingredient lookups to keep scheduled ingest bounded. */
export const FLIPP_SUPPLEMENTAL_MAX_SEARCH_TERMS = 30;

/**
 * Why a Flipp read looked empty. Every chain can log this.
 * provedEmpty / requestFailed here are the combined flags, same rules as
 * noCurrentFlyer: a thrown request never reaches this object.
 */
export type FlippWeeklyAdDiagnostics = {
  merchantItemsTotal: number;
  merchantItemsForMerchant: number;
  merchantNamesSeen: string[];
  merchantNamesTruncated: boolean;
  merchantProvedEmpty: boolean;
  merchantRequestFailed: boolean;
  flyersTotal: number;
  flyersForMerchant: number;
  flyersSelected: number;
  flyerLookupsTried: number;
  flyerLookupsFailed: number;
  flyersProvedEmpty: boolean;
  flyersRequestFailed: boolean;
  ingredientSearchesTried: number;
  ingredientSearchesFailed: number;
  ingredientItemsKept: number;
  ingredientRequestFailed: boolean;
  noCurrentFlyer: boolean;
  provedEmpty: boolean;
  requestFailed: boolean;
};

const latestFlippDiagnostics = new Map<string, FlippWeeklyAdDiagnostics>();

/** Last diagnostics for this chain. The ingest service reads this after a turn. */
export function takeFlippWeeklyAdDiagnostics(
  chain: string,
): FlippWeeklyAdDiagnostics | undefined {
  const value = latestFlippDiagnostics.get(chain);
  latestFlippDiagnostics.delete(chain);
  return value;
}

export function emptyFlippWeeklyAdDiagnostics(input?: {
  noCurrentFlyer?: boolean;
}): FlippWeeklyAdDiagnostics {
  const noCurrentFlyer = input?.noCurrentFlyer === true;
  return {
    merchantItemsTotal: 0,
    merchantItemsForMerchant: 0,
    merchantNamesSeen: [],
    merchantNamesTruncated: false,
    merchantProvedEmpty: noCurrentFlyer,
    merchantRequestFailed: false,
    flyersTotal: 0,
    flyersForMerchant: 0,
    flyersSelected: 0,
    flyerLookupsTried: 0,
    flyerLookupsFailed: 0,
    flyersProvedEmpty: noCurrentFlyer,
    flyersRequestFailed: false,
    ingredientSearchesTried: 0,
    ingredientSearchesFailed: 0,
    ingredientItemsKept: 0,
    ingredientRequestFailed: false,
    noCurrentFlyer,
    provedEmpty: noCurrentFlyer,
    requestFailed: false,
  };
}

export function formatFlippWeeklyAdDetail(diagnostics: FlippWeeklyAdDiagnostics): string {
  const seen =
    diagnostics.merchantItemsForMerchant === 0 && diagnostics.merchantNamesSeen.length > 0
      ? ` (seen: ${diagnostics.merchantNamesSeen.join(", ")}${diagnostics.merchantNamesTruncated ? "…" : ""})`
      : "";
  return [
    `flipp: merchant ${diagnostics.merchantItemsForMerchant}/${diagnostics.merchantItemsTotal} items${seen}`,
    `flyers ${diagnostics.flyersForMerchant}/${diagnostics.flyersTotal} selected ${diagnostics.flyersSelected}`,
    `lookups ${diagnostics.flyerLookupsTried} tried ${diagnostics.flyerLookupsFailed} failed`,
    `ingredient searches ${diagnostics.ingredientSearchesTried} tried ${diagnostics.ingredientSearchesFailed} failed ${diagnostics.ingredientItemsKept} kept`,
  ].join(", ");
}

export async function resolveFlippWeeklyAdOffersForChain(input: {
  chain: string;
  zipCode: string;
  merchantName: FlippWeeklyAdMerchantName;
  trackedIngredientIds: string[];
  catalogIngredients?: CatalogIngredient[];
  extraSearchTermsByIngredientId?: Record<string, string[]>;
}): Promise<{
  rawOffers: WeeklyAdRawOffer[];
  retrievalLabel: string;
  /**
   * True only when the merchant search and the flyer list both returned the
   * expected JSON and neither one had a current flyer for this merchant, and
   * every supplemental search that ran also returned expected JSON.
   * A thrown request never reaches this flag. An unexpected body or a
   * swallowed item lookup leaves it false.
   */
  noCurrentFlyer: boolean;
  /** Always set by this function. Optional so existing chain mocks stay valid. */
  diagnostics?: FlippWeeklyAdDiagnostics;
}> {
  const merchant = await readFlippMerchantSearch({
    zipCode: input.zipCode,
    merchantName: input.merchantName,
  });
  const flyers = await readFlippMerchantFlyers({
    zipCode: input.zipCode,
    merchantName: input.merchantName,
  });

  let rawOffers = mergeWeeklyAdRawOffers(merchant.offers, flyers.offers);
  let retrievalLabel =
    flyers.offers.length > 0
      ? "Flipp syndicated weekly-ad feed + flyer lookup"
      : "Flipp syndicated weekly-ad feed";
  let supplementalFailed = false;
  let supplemental:
    | Awaited<ReturnType<typeof readFlippSupplementalSearches>>
    | undefined;

  const unmatchedIngredientIds = listUnmatchedTrackedIngredientIds(
    input.chain,
    rawOffers,
    input.trackedIngredientIds,
    input.catalogIngredients,
    input.extraSearchTermsByIngredientId,
  );

  if (unmatchedIngredientIds.length > 0) {
    const supplementalSearchTerms = buildSupplementalFlippSearchTermsForIngredients(
      unmatchedIngredientIds,
      input.catalogIngredients,
    );
    if (supplementalSearchTerms.length > 0) {
      supplemental = await readFlippSupplementalSearches({
        zipCode: input.zipCode,
        merchantName: input.merchantName,
        searchTerms: supplementalSearchTerms,
      });
      rawOffers = mergeWeeklyAdRawOffers(rawOffers, supplemental.offers);
      if (supplemental.requestFailed) {
        supplementalFailed = true;
      }
      if (supplemental.offers.length > 0) {
        retrievalLabel = `${retrievalLabel} + ingredient searches`;
      }
    }
  }

  const noCurrentFlyer =
    rawOffers.length === 0 &&
    merchant.provedEmpty &&
    flyers.provedEmpty &&
    !merchant.requestFailed &&
    !flyers.requestFailed &&
    !supplementalFailed;

  const diagnostics: FlippWeeklyAdDiagnostics = {
    merchantItemsTotal: merchant.detail?.itemsTotal ?? 0,
    merchantItemsForMerchant: merchant.detail?.itemsForMerchant ?? 0,
    merchantNamesSeen: merchant.detail?.merchantNamesSeen ?? [],
    merchantNamesTruncated: merchant.detail?.merchantNamesTruncated === true,
    merchantProvedEmpty: merchant.provedEmpty,
    merchantRequestFailed: merchant.requestFailed,
    flyersTotal: flyers.detail?.flyersTotal ?? 0,
    flyersForMerchant: flyers.detail?.flyersForMerchant ?? 0,
    flyersSelected: flyers.detail?.flyersSelected ?? 0,
    flyerLookupsTried: flyers.detail?.lookupsTried ?? 0,
    flyerLookupsFailed: flyers.detail?.lookupsFailed ?? 0,
    flyersProvedEmpty: flyers.provedEmpty,
    flyersRequestFailed: flyers.requestFailed,
    ingredientSearchesTried: supplemental?.detail?.searchesTried ?? 0,
    ingredientSearchesFailed: supplemental?.detail?.searchesFailed ?? 0,
    ingredientItemsKept: supplemental?.detail?.itemsKept ?? 0,
    ingredientRequestFailed: supplementalFailed,
    noCurrentFlyer,
    provedEmpty:
      merchant.provedEmpty &&
      flyers.provedEmpty &&
      !merchant.requestFailed &&
      !flyers.requestFailed &&
      !supplementalFailed,
    requestFailed:
      merchant.requestFailed || flyers.requestFailed || supplementalFailed,
  };
  latestFlippDiagnostics.set(input.chain, diagnostics);

  return { rawOffers, retrievalLabel, noCurrentFlyer, diagnostics };
}

export function buildSupplementalFlippSearchTermsForIngredients(
  unmatchedIngredientIds: string[],
  catalogIngredients: CatalogIngredient[] = INTERNAL_CATALOG_INGREDIENTS,
) {
  const terms: string[] = [];
  const seen = new Set<string>();

  for (const ingredientId of unmatchedIngredientIds) {
    if (terms.length >= FLIPP_SUPPLEMENTAL_MAX_SEARCH_TERMS) {
      break;
    }

    const ingredient = catalogIngredients.find(
      (entry) => entry.id === ingredientId,
    );
    if (!ingredient) {
      continue;
    }

    const primaryTerm = getWeeklyAdIngredientSearchTerms(ingredient).find(
      (term) => term.length >= 4,
    );
    if (!primaryTerm) {
      continue;
    }

    const normalized = primaryTerm.toLowerCase();
    if (seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    terms.push(primaryTerm);
  }

  return terms;
}

function listUnmatchedTrackedIngredientIds(
  chain: string,
  rawOffers: WeeklyAdRawOffer[],
  trackedIngredientIds: string[],
  catalogIngredients?: CatalogIngredient[],
  extraSearchTermsByIngredientId?: Record<string, string[]>,
) {
  const matchedOffers = matchWeeklyAdOffers({
    chain,
    storeId: "matching-probe",
    sourceUrl: "flipp://matching-probe",
    observedAt: new Date().toISOString(),
    rawOffers,
    trackedIngredientIds,
    catalogIngredients,
    extraSearchTermsByIngredientId,
  });

  const matchedIds = new Set(
    matchedOffers
      .map((offer) => offer.ingredientId)
      .filter((ingredientId): ingredientId is string => Boolean(ingredientId)),
  );

  return trackedIngredientIds.filter((ingredientId) => !matchedIds.has(ingredientId));
}
