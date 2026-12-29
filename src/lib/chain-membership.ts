/**
 * Runtime roster of who we *attempt* for dinner estimates and fail-loud ingest.
 * Production loads this from `chain_registry`. Floors (match count, confidence)
 * stay in code.
 */
export type SaleFeedChain = {
  chainId: string;
  displayName: string;
  nameMatchFragments: readonly string[];
};

export type ChainMembershipSnapshot = {
  shopperRankedChainIds: readonly string[];
  settingsSelectableChainIds: readonly string[];
  weeklyAdEligibleChainIds: readonly string[];
  /** Chains whose flyer feed has already saved sale prices. */
  saleFeedChains?: readonly SaleFeedChain[];
  /**
   * Shopper-ranked chains that have priced a store on three nights.
   * Absent means every shopper-ranked chain is already in that set.
   * An empty array means none have graduated.
   */
  priceGraduatedChainIds?: readonly string[];
};

/**
 * Adapter ids that have dinner/weekly-ad code today. CI asserts every
 * `shopper_ranked` registry row is in this set — not that the set equals the DB.
 */
export const KNOWN_DINNER_ADAPTER_CHAIN_IDS = [
  "kroger",
  "aldi",
  "publix",
  "food-lion",
  "lidl",
  "walmart",
  "dollar-general",
  "whole-foods",
  "target",
] as const;

export type KnownDinnerAdapterChainId =
  (typeof KNOWN_DINNER_ADAPTER_CHAIN_IDS)[number];

/** Seeded `shopper_ranked` set after Walmart (`056`) was re-enabled and Target (`052`) stayed parked. */
export const FIXTURE_SHOPPER_RANKED_CHAIN_IDS = [
  "kroger",
  "aldi",
  "publix",
  "food-lion",
  "dollar-general",
  "whole-foods",
  "lidl",
  "walmart",
] as const;

/** Ranked chains that have already priced a store on three nights after `056`. */
export const FIXTURE_PRICE_GRADUATED_CHAIN_IDS = [
  "kroger",
  "aldi",
  "publix",
  "food-lion",
  "dollar-general",
  "whole-foods",
  "lidl",
] as const;

/** Empty roster — no chain is attempted for dinners (fail closed). */
export const EMPTY_CHAIN_MEMBERSHIP: ChainMembershipSnapshot = {
  shopperRankedChainIds: [],
  settingsSelectableChainIds: [],
  weeklyAdEligibleChainIds: [],
};

/**
 * Test/CI snapshot matching the current seeded registry ranked set.
 * Production market-search and ingest must call `loadChainMembership()`.
 */
export const FIXTURE_CHAIN_MEMBERSHIP: ChainMembershipSnapshot = {
  shopperRankedChainIds: [...FIXTURE_SHOPPER_RANKED_CHAIN_IDS],
  settingsSelectableChainIds: [...FIXTURE_SHOPPER_RANKED_CHAIN_IDS],
  weeklyAdEligibleChainIds: [...KNOWN_DINNER_ADAPTER_CHAIN_IDS],
  priceGraduatedChainIds: [...FIXTURE_PRICE_GRADUATED_CHAIN_IDS],
};

export function membershipFromRegistryRows(
  rows: readonly {
    chainId: string;
    shopperRanked: boolean;
    settingsSelectable: boolean;
    weeklyAdEligible: boolean;
    displayName?: string;
    nameMatchFragments?: readonly string[];
    saleDiscoveryStrategy?: string;
    priceGraduated?: boolean;
  }[],
): ChainMembershipSnapshot {
  return {
    shopperRankedChainIds: rows
      .filter((row) => row.shopperRanked)
      .map((row) => row.chainId),
    priceGraduatedChainIds: rows
      .filter((row) => row.shopperRanked && row.priceGraduated !== false)
      .map((row) => row.chainId),
    settingsSelectableChainIds: rows
      .filter((row) => row.settingsSelectable)
      .map((row) => row.chainId),
    weeklyAdEligibleChainIds: rows
      .filter((row) => row.weeklyAdEligible)
      .map((row) => row.chainId),
    saleFeedChains: rows
      .filter((row) => row.saleDiscoveryStrategy === "flipp")
      .map((row) => ({
        chainId: row.chainId,
        displayName: row.displayName ?? row.chainId,
        nameMatchFragments: row.nameMatchFragments ?? [],
      })),
  };
}

export function matchSaleFeedChainByName(
  name: string,
  chains: readonly SaleFeedChain[] | undefined,
): SaleFeedChain | undefined {
  const normalized = name.trim().toLowerCase();
  if (!normalized || !chains) {
    return undefined;
  }
  let best: SaleFeedChain | undefined;
  let bestLength = 2;
  for (const chain of chains) {
    const needles = [chain.displayName, ...chain.nameMatchFragments];
    for (const fragment of needles) {
      const needle = fragment.trim().toLowerCase();
      if (needle.length > bestLength && normalized.includes(needle)) {
        best = chain;
        bestLength = needle.length;
      }
    }
  }
  return best;
}

export function membershipFromShopperRankedIds(
  chainIds: readonly string[] | undefined,
): ChainMembershipSnapshot {
  if (!chainIds || chainIds.length === 0) {
    return EMPTY_CHAIN_MEMBERSHIP;
  }

  return {
    shopperRankedChainIds: [...chainIds],
    settingsSelectableChainIds: [...chainIds],
    weeklyAdEligibleChainIds: [...chainIds],
  };
}

export function isShopperRankedChain(
  membership: ChainMembershipSnapshot,
  chain: string | undefined,
): boolean {
  if (!chain) {
    return false;
  }

  return membership.shopperRankedChainIds.includes(chain);
}

export function isSettingsSelectableChain(
  membership: ChainMembershipSnapshot,
  chain: string | undefined,
): boolean {
  if (!chain) {
    return false;
  }

  return membership.settingsSelectableChainIds.includes(chain);
}

export function shopperRankedChainSet(
  membership: ChainMembershipSnapshot,
): Set<string> {
  return new Set(membership.shopperRankedChainIds);
}

export function rankedChainIdsHaveKnownAdapters(
  rankedChainIds: readonly string[],
): boolean {
  const known = new Set<string>(KNOWN_DINNER_ADAPTER_CHAIN_IDS);
  return rankedChainIds.every((chainId) => known.has(chainId));
}
