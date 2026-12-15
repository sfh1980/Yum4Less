import type { CatalogIngredient } from "@/lib/ingredient-category";
import type { StoreChain } from "@/lib/provider-rollout";

export type WeeklyAdChain = Extract<
  StoreChain,
  | "kroger"
  | "publix"
  | "walmart"
  | "aldi"
  | "food-lion"
  | "lidl"
  | "dollar-general"
  | "target"
  | "whole-foods"
>;

export type WeeklyAdIngestionStatus =
  | "research"
  | "not-configured"
  | "blocked-terms"
  | "live"
  | "cached"
  | "error";

export type WeeklyAdRawOffer = {
  productName: string;
  price: number;
  saleLabel?: string;
  validFrom?: string;
  validThrough?: string;
};

export type WeeklyAdOffer = {
  chain: WeeklyAdChain;
  storeId: string;
  ingredientId?: string;
  productName: string;
  price: number;
  saleLabel?: string;
  validFrom?: string;
  validThrough?: string;
  sourceUrl: string;
  observedAt: string;
  confidenceScore: number;
  matchConfidence?: number;
};

export type WeeklyAdIngestionResult = {
  chain: WeeklyAdChain;
  label: string;
  status: WeeklyAdIngestionStatus;
  provenance: "weekly-ad-scrape" | "weekly-ad-partner-feed" | "not-configured";
  retrievalMode: "none" | "live" | "cached";
  configured: boolean;
  fallbackUsed: boolean;
  offers: WeeklyAdOffer[];
  /** Publix savings-card count for this fetch. Other chains leave it unset. */
  rawCardCount?: number;
  /** Priced offers parsed from the page, before ingredient matching. */
  scrapeOfferCount?: number;
  /**
   * The latest store-page parse was thin (under half the remembered card count,
   * or under the no-baseline minimum). A healthy parse leaves this false.
   */
  thinPage?: boolean;
  /** Why this harvest was thin, when a sanity check supplied a sentence. */
  thinReason?: string;
  /** Short fetch-failed text. No URL, token, or store id. */
  missDetail?: string;
  /**
   * One extra ingest-log line after an error. Not part of `message`, so the
   * morning note and run stats still match the existing error text.
   */
  failureDetail?: string;
  /**
   * Every source answered and none had a current or upcoming flyer.
   * The turn is not an error. The night does not fail because of it.
   */
  noFlyer?: boolean;
  /**
   * False when this group's error must not fail the night.
   * Omitted means the chain-level rule still decides.
   */
  failLoud?: boolean;
  message: string;
  fetchedAt: string;
  termsNote: string;
};

export type WeeklyAdIngestionInput = {
  chain: WeeklyAdChain;
  storeId: string;
  storeName: string;
  zipCode: string;
  trackedIngredientIds: string[];
  catalogIngredients?: CatalogIngredient[];
  extraSearchTermsByIngredientId?: Record<string, string[]>;
};

export type WeeklyAdIngestionClient = {
  chain: WeeklyAdChain;
  label: string;
  configured: boolean;
  researchTargets: string[];
  ingestWeeklyAd(input: WeeklyAdIngestionInput): Promise<WeeklyAdIngestionResult>;
  /**
   * Retailer store id this adapter already resolves for the flyer ZIP.
   * Present only when the fetch is a store page rather than a ZIP flyer.
   */
  resolveNightlyRetailerStoreId?(zipCode: string): Promise<string | null>;
};

export type WeeklyAdOfferSyncSummary = {
  chain: WeeklyAdChain;
  storeId: string;
  syncedCount: number;
  skippedCount: number;
  failedCount: number;
  retrievalMode: WeeklyAdIngestionResult["retrievalMode"];
  message: string;
  /** False when this group's persist failure must not fail the night. */
  failLoud?: boolean;
};

/**
 * All-time weekly-ad scrape row inventory per store — not a freshness or health signal.
 * Compare with `weeklyAdPromotionReadiness` when diagnosing stale vs missing ingest.
 */
export type WeeklyAdIngestionStatusSummary = {
  chain: WeeklyAdChain;
  storeId: string;
  sourceName: string;
  observationCount: number;
  lastCapturedAt?: string;
  message: string;
};

export function getWeeklyAdSourceName(chain: WeeklyAdChain): string {
  return `${chain}-weekly-ad-scrape`;
}
