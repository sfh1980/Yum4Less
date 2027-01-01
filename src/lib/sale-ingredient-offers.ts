import type {
  CatalogIngredient,
  CatalogPriceObservation,
  CatalogStore,
} from "@/lib/market-catalog-types";
import { isLiveRankedPriceSource } from "@/lib/price-source-policy";

export type SaleIngredientOfferDetail = {
  storeId: string;
  storeName: string;
  price: number;
  saleLabel?: string;
  priceSource?: string;
  freshnessDaysAgo: number;
  freshnessHoursAgo?: number;
  validThrough?: string;
  lastVerifiedHoursAgo?: number;
  trustLabel: "directional" | "estimated";
};

export type SaleIngredientChoice = {
  ingredientId: string;
  ingredientName: string;
  lowestEstimatedPrice: number;
  storeOfferCount: number;
  saleLabel?: string;
  trustLabel: "directional" | "estimated";
  freshnessHoursAgo?: number;
  validThrough?: string;
  lastVerifiedHoursAgo?: number;
  offers: SaleIngredientOfferDetail[];
};

function formatPrintedAdEnd(validThrough: string): string | undefined {
  const end = new Date(validThrough);
  if (Number.isNaN(end.getTime()) || end.getTime() < Date.now()) {
    return undefined;
  }
  return end.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function firstSeenHours(input: {
  freshnessHoursAgo?: number;
  freshnessDaysAgo?: number;
}): number | undefined {
  return (
    input.freshnessHoursAgo ??
    (input.freshnessDaysAgo !== undefined
      ? input.freshnessDaysAgo * 24
      : undefined)
  );
}

/** Shopper-facing data-age line for ingredient rows (emphasis E). */
export function formatIngredientPriceAge(input: {
  freshnessHoursAgo?: number;
  freshnessDaysAgo?: number;
  validThrough?: string;
  lastVerifiedHoursAgo?: number;
}): string | undefined {
  const printedEnd = input.validThrough
    ? formatPrintedAdEnd(input.validThrough)
    : undefined;
  const freshnessHours = firstSeenHours(input);
  const stillInAd =
    input.lastVerifiedHoursAgo !== undefined &&
    input.lastVerifiedHoursAgo <= 24 &&
    freshnessHours !== undefined &&
    freshnessHours >= 24;

  if (printedEnd) {
    return stillInAd
      ? `From this week's ad (through ${printedEnd}). Still in this week's ad`
      : `From this week's ad (through ${printedEnd})`;
  }

  if (freshnessHours === undefined) {
    return undefined;
  }

  if (freshnessHours >= 24) {
    const days = Math.max(1, Math.round(freshnessHours / 24));
    const firstSeen =
      days === 1
        ? "Price first seen 1 day ago"
        : `Price first seen ${days} days ago`;
    return stillInAd ? `${firstSeen}. Still in this week's ad` : firstSeen;
  }

  if (freshnessHours < 1) {
    return "Prices from less than 1 hour ago";
  }

  if (freshnessHours < 2) {
    return "Prices from ~1 hour ago";
  }

  return `Prices from ~${Math.round(freshnessHours)} hours ago`;
}

/** Card-level data-age line averaged across a meal shopping plan (emphasis E). */
export function formatMealPriceAgeFromShoppingPlan(
  items: {
    freshnessHoursAgo?: number;
    freshnessDaysAgo?: number;
    validThrough?: string;
    lastVerifiedHoursAgo?: number;
  }[],
): string | undefined {
  if (items.length === 0) {
    return undefined;
  }

  const dated = items
    .map((item) => item.validThrough)
    .filter((value): value is string => Boolean(value))
    .sort();
  const oldestHours = Math.max(
    ...items.map(
      (item) => item.freshnessHoursAgo ?? (item.freshnessDaysAgo ?? 0) * 24,
    ),
  );
  const newestVerify = items
    .map((item) => item.lastVerifiedHoursAgo)
    .filter((value): value is number => value !== undefined);
  return formatIngredientPriceAge({
    freshnessHoursAgo: oldestHours,
    validThrough: dated[0],
    lastVerifiedHoursAgo:
      newestVerify.length > 0 ? Math.min(...newestVerify) : undefined,
  });
}

function roundCurrency(value: number) {
  return Math.round(value * 100) / 100;
}

function resolveTrustLabel(observation: CatalogPriceObservation): "directional" | "estimated" {
  if (
    observation.priceSourceKind === "weekly-ad" ||
    observation.priceSource?.includes("-weekly-ad-scrape")
  ) {
    return "directional";
  }

  return "estimated";
}

/**
 * Builds shopper-facing sale ingredient choices from nearby store price rows.
 * Includes weekly-ad sale rows and official online cache rows when present.
 */
export function buildNearbySaleIngredientChoices(input: {
  nearbyStores: Array<Pick<CatalogStore, "id" | "name">>;
  priceObservations: CatalogPriceObservation[];
  ingredients: CatalogIngredient[];
}): SaleIngredientChoice[] {
  const storeNameById = new Map(
    input.nearbyStores.map((store) => [store.id, store.name]),
  );
  const ingredientNameById = new Map(
    (input.ingredients ?? []).map((ingredient) => [ingredient.id, ingredient.name]),
  );
  const nearbyStoreIds = new Set(input.nearbyStores.map((store) => store.id));

  const offersByIngredient = new Map<string, SaleIngredientOfferDetail[]>();

  for (const observation of input.priceObservations) {
    if (!nearbyStoreIds.has(observation.storeId)) {
      continue;
    }

    if (!isLiveRankedPriceSource(observation.priceSource)) {
      continue;
    }

    const storeName = storeNameById.get(observation.storeId);
    if (!storeName) {
      continue;
    }

    const detail: SaleIngredientOfferDetail = {
      storeId: observation.storeId,
      storeName,
      price: observation.price,
      saleLabel: observation.saleLabel,
      priceSource: observation.priceSource,
      freshnessDaysAgo: observation.freshnessDaysAgo,
      freshnessHoursAgo: observation.freshnessHoursAgo,
      validThrough: observation.validThrough,
      lastVerifiedHoursAgo: observation.lastVerifiedHoursAgo,
      trustLabel: resolveTrustLabel(observation),
    };

    const current = offersByIngredient.get(observation.ingredientId) ?? [];
    current.push(detail);
    offersByIngredient.set(observation.ingredientId, current);
  }

  const choices: SaleIngredientChoice[] = [];

  for (const [ingredientId, offers] of offersByIngredient.entries()) {
    const ingredientName =
      ingredientNameById.get(ingredientId) ??
      offers[0]?.saleLabel?.split(" ")[0] ??
      ingredientId.replace(/-/g, " ");

    const sortedOffers = [...offers].sort((left, right) => left.price - right.price);
    const primaryOffer = sortedOffers[0]!;

    const freshnessHoursAgo = Math.min(
      ...sortedOffers.map(
        (offer) => offer.freshnessHoursAgo ?? offer.freshnessDaysAgo * 24,
      ),
    );

    choices.push({
      ingredientId,
      ingredientName,
      lowestEstimatedPrice: roundCurrency(primaryOffer.price),
      storeOfferCount: sortedOffers.length,
      saleLabel: sortedOffers.find((offer) => offer.saleLabel)?.saleLabel,
      trustLabel: primaryOffer.trustLabel,
      freshnessHoursAgo,
      validThrough: primaryOffer.validThrough,
      lastVerifiedHoursAgo: primaryOffer.lastVerifiedHoursAgo,
      offers: sortedOffers,
    });
  }

  return choices.sort((left, right) =>
    left.ingredientName.localeCompare(right.ingredientName),
  );
}

/** Ingredient IDs with ranked price rows at the given stores (default rank scope). */
export function collectRankableIngredientIdsAtStores(
  observations: CatalogPriceObservation[],
  storeIds?: Set<string>,
): string[] {
  const ids = new Set<string>();

  for (const observation of observations) {
    if (storeIds && !storeIds.has(observation.storeId)) {
      continue;
    }

    if (!isLiveRankedPriceSource(observation.priceSource)) {
      continue;
    }

    ids.add(observation.ingredientId);
  }

  return [...ids].sort();
}

export function filterRecipesBySelectedIngredientIds<T extends { ingredients: Array<{ ingredientId: string }> }>(
  recipes: T[],
  selectedIngredientIds: string[] | undefined,
): T[] {
  if (!selectedIngredientIds || selectedIngredientIds.length === 0) {
    return recipes;
  }

  const selected = new Set(selectedIngredientIds);

  return recipes.filter((recipe) =>
    recipe.ingredients.some((line) => selected.has(line.ingredientId)),
  );
}
