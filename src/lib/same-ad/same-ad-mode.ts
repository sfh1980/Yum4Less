/**
 * Which same-ad check a chain gets. The columns are on chain_registry.
 * The function does not name a chain.
 *
 * retailer_json / retailer_html: compare a few stores' own promotions.
 * hybrid, no official price API, locator strategy: compare a sample of store pages.
 * flipp, or hybrid with a Flipp merchant name: compare flyer ids from one list per ZIP.
 */

export type SameAdMode = "flipp_regional" | "store_page" | "store_promotions" | "none";

export type SameAdModeInput = {
  saleDiscoveryStrategy: string;
  officialPricingAdapter: string | null;
  locationStrategy: string;
  flippMerchantName: string | null;
  weeklyAdAdapter: string | null;
};

export function sameAdMode(row: SameAdModeInput): SameAdMode {
  const strategy = row.saleDiscoveryStrategy.trim();
  if (strategy === "retailer_json" || strategy === "retailer_html") {
    return "store_promotions";
  }

  const locator = row.locationStrategy.includes("locator");
  if (
    strategy === "hybrid" &&
    !row.officialPricingAdapter?.trim() &&
    locator &&
    Boolean(row.weeklyAdAdapter?.trim())
  ) {
    return "store_page";
  }

  if (
    row.flippMerchantName?.trim() &&
    (strategy === "flipp" || strategy === "hybrid")
  ) {
    return "flipp_regional";
  }

  return "none";
}
