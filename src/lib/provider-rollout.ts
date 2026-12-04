import {
  FIXTURE_CHAIN_MEMBERSHIP,
  isShopperRankedChain,
  type ChainMembershipSnapshot,
} from "@/lib/chain-membership";
import {
  buildDirectionalRolloutNote,
  inferShopperBannerDisplayName,
  inferStoreChainFromCatalog,
  inferStoreChainFromName,
  listProviderCatalogRolloutChains,
  type CatalogStoreChainInput,
} from "@/lib/chain-rollout-policy";
import type { CatalogStore } from "@/lib/market-catalog-types";

export type StoreChain =
  | "kroger"
  | "publix"
  | "walmart"
  | "aldi"
  | "bjs"
  | "food-lion"
  | "lidl"
  | "trader-joes"
  | "dollar-general"
  | "target"
  | "whole-foods"
  | "unknown";

export type ProviderRolloutStatus =
  | "weekly-ad-preview"
  | "official-api-preview"
  | "limited-coverage"
  | "coming-soon";

export type ProviderRolloutEntry = {
  chain: StoreChain;
  label: string;
  status: ProviderRolloutStatus;
  recommendationEnabled: boolean;
  priority: 1 | 2 | 3 | 4 | 5 | 99;
  note: string;
};

export const PLANNING_ONLY_ROLLOUT_NOTE =
  "Shown on the map for nearby planning — dinner price estimates are not available from this store yet.";

export type WeeklyAdRolloutContext = {
  matchedIngredientCount: number;
  usesWeeklyAdSource: boolean;
  weeklyAdPromotionPassed: boolean;
  krogerOfficialApiPromotionPassed?: boolean;
  freshOfficialApiMatchedCount?: number;
  label?: string;
};

const PROVIDER_ROLLOUT: Record<StoreChain, ProviderRolloutEntry> = {
  kroger: {
    chain: "kroger",
    label: "Kroger",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 1,
    note: buildDirectionalRolloutNote("Kroger"),
  },
  publix: {
    chain: "publix",
    label: "Publix",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 2,
    note: buildDirectionalRolloutNote("Publix"),
  },
  walmart: {
    chain: "walmart",
    label: "Walmart",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 3,
    note: buildDirectionalRolloutNote("Walmart"),
  },
  aldi: {
    chain: "aldi",
    label: "Aldi",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 4,
    note: buildDirectionalRolloutNote("Aldi"),
  },
  bjs: {
    chain: "bjs",
    label: "BJ's",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 5,
    note: PLANNING_ONLY_ROLLOUT_NOTE,
  },
  "food-lion": {
    chain: "food-lion",
    label: "Food Lion",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 99,
    note: buildDirectionalRolloutNote("Food Lion"),
  },
  lidl: {
    chain: "lidl",
    label: "Lidl",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 5,
    note:
      "Lidl prices are from a weekly ad for this ZIP, not this store. Check the price in the store.",
  },
  "trader-joes": {
    chain: "trader-joes",
    label: "Trader Joe's",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 99,
    note: PLANNING_ONLY_ROLLOUT_NOTE,
  },
  "dollar-general": {
    chain: "dollar-general",
    label: "Dollar General",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 99,
    note:
      "Dollar General prices are from a weekly ad for this ZIP, not this store. Dinner totals show only when this is the main grocery store nearby. Check the price in the store.",
  },
  target: {
    chain: "target",
    label: "Target",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 5,
    note: buildDirectionalRolloutNote("Target"),
  },
  "whole-foods": {
    chain: "whole-foods",
    label: "Whole Foods",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 5,
    note: buildDirectionalRolloutNote("Whole Foods"),
  },
  unknown: {
    chain: "unknown",
    label: "Other stores",
    status: "coming-soon",
    recommendationEnabled: false,
    priority: 99,
    note: PLANNING_ONLY_ROLLOUT_NOTE,
  },
};

function isChainSpecificCatalogNote(entry: ProviderRolloutEntry): boolean {
  return (
    entry.note !== buildDirectionalRolloutNote(entry.label) &&
    entry.note !== PLANNING_ONLY_ROLLOUT_NOTE
  );
}

/**
 * A chain that is not shopper-ranked, and has no chain-specific note, is
 * planning-only. Lidl and Dollar General keep their ZIP-ad sentences.
 */
export function chainShowsPlanningOnlyNote(
  chain: StoreChain,
  membership: ChainMembershipSnapshot,
): boolean {
  if (isShopperRankedChain(membership, chain)) {
    return false;
  }
  return !isChainSpecificCatalogNote(PROVIDER_ROLLOUT[chain]);
}

export function rolloutEntryForShopper(
  rollout: ProviderRolloutEntry,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry {
  if (!chainShowsPlanningOnlyNote(rollout.chain, membership)) {
    return rollout;
  }
  return {
    ...rollout,
    status: "coming-soon",
    recommendationEnabled: false,
    note: PLANNING_ONLY_ROLLOUT_NOTE,
  };
}

/**
 * Store-card note. Kroger-family banners keep the shared rollout, and the
 * sentence uses the shopper banner (Harris Teeter stays Harris Teeter).
 */
export function shopperRolloutNoteForStore(
  storeName: string,
  rollout: ProviderRolloutEntry,
): string {
  const banner = inferShopperBannerDisplayName(storeName) ?? rollout.label;
  if (banner === rollout.label || !rollout.note.startsWith(rollout.label)) {
    return rollout.note;
  }
  return `${banner}${rollout.note.slice(rollout.label.length)}`;
}

export function getProviderRolloutForStore(
  storeName: string,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry {
  return rolloutEntryForShopper(
    PROVIDER_ROLLOUT[inferStoreChainFromName(storeName)],
    membership,
  );
}

export function getProviderRolloutForCatalogStore(
  store: Pick<CatalogStore, "id" | "name" | "sourceName"> | CatalogStoreChainInput,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry {
  return rolloutEntryForShopper(
    PROVIDER_ROLLOUT[inferStoreChainFromCatalog(store)],
    membership,
  );
}

export function resolveProviderRolloutForStore(
  storeName: string,
  weeklyAdContext?: WeeklyAdRolloutContext,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry {
  return rolloutEntryForShopper(
    resolveProviderRolloutForBase(
      PROVIDER_ROLLOUT[inferStoreChainFromName(storeName)],
      weeklyAdContext,
    ),
    membership,
  );
}

export function resolveProviderRolloutForCatalogStore(
  store: Pick<CatalogStore, "id" | "name" | "sourceName"> | CatalogStoreChainInput,
  weeklyAdContext?: WeeklyAdRolloutContext,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry {
  return rolloutEntryForShopper(
    resolveProviderRolloutForBase(
      PROVIDER_ROLLOUT[inferStoreChainFromCatalog(store)],
      weeklyAdContext,
    ),
    membership,
  );
}

function resolveProviderRolloutForBase(
  base: ProviderRolloutEntry,
  weeklyAdContext?: WeeklyAdRolloutContext,
): ProviderRolloutEntry {
  if (weeklyAdContext?.weeklyAdPromotionPassed) {
    const matched = weeklyAdContext.matchedIngredientCount;
    const label = weeklyAdContext.label ?? base.label;
    const note =
      base.chain === "dollar-general"
        ? `These Dollar General prices are from a weekly ad for this ZIP, not this store (${matched} matching items). Check the price, package size, and tags in the store.`
        : base.chain === "lidl"
          ? `These Lidl prices are from a weekly ad for this ZIP, not this store (${matched} matching items). Check the price in the store.`
          : `${label} meal prices use saved sale prices (${matched} matched ingredients). Totals are estimated—verify price, package size, and tags in store before checkout.`;
    return {
      ...base,
      status: "weekly-ad-preview",
      recommendationEnabled: true,
      note,
    };
  }

  if (
    base.chain === "kroger" &&
    weeklyAdContext?.krogerOfficialApiPromotionPassed
  ) {
    const freshCount = weeklyAdContext.freshOfficialApiMatchedCount ?? 0;
    return {
      ...base,
      status: "official-api-preview",
      recommendationEnabled: true,
      note: `${base.label} meal prices use recently checked online store prices (${freshCount} fresh ingredient price(s) within 24 hours). Totals are estimated—verify price, package size, and tags in store before checkout.`,
    };
  }

  if (weeklyAdContext?.usesWeeklyAdSource) {
    return {
      ...base,
      status: "limited-coverage",
      recommendationEnabled: false,
      note: `${base.label} has some saved sale prices (${weeklyAdContext.matchedIngredientCount} matched ingredients), but coverage is limited for dinner estimates right now.`,
    };
  }

  return base;
}

export function listResolvedProviderRollout(input?: {
  weeklyAdPromotionByChain?: Partial<Record<StoreChain, WeeklyAdRolloutContext>>;
  membership?: ChainMembershipSnapshot;
}): ProviderRolloutEntry[] {
  const membership = input?.membership ?? FIXTURE_CHAIN_MEMBERSHIP;
  return listProviderCatalogRolloutChains().map((chain) => {
    const entry = PROVIDER_ROLLOUT[chain];
    const weeklyAdContext = input?.weeklyAdPromotionByChain?.[entry.chain];
    const resolved = !weeklyAdContext?.weeklyAdPromotionPassed
      ? entry
      : {
          ...entry,
          status: "weekly-ad-preview" as const,
          recommendationEnabled: true,
          note: `${entry.label} meal prices can use saved sale prices when nearby stores have enough coverage. Totals are estimated—verify in store before checkout.`,
        };
    return rolloutEntryForShopper(resolved, membership);
  });
}

export function listProviderRollout(
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): ProviderRolloutEntry[] {
  return listProviderCatalogRolloutChains().map((chain) =>
    rolloutEntryForShopper(PROVIDER_ROLLOUT[chain], membership),
  );
}

