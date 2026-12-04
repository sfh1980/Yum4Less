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
   * `chain_registry.sale_discovery_strategy` by chain id.
   * Only the exact value `flipp` is copied into `saleFeedChains`.
   */
  saleDiscoveryStrategyByChainId?: Readonly<Record<string, string>>;
};

/**
 * Parked chains keep this existing value.
 * `flipp` is reserved for saleFeedChains and can turn dinner totals on.
 */
export const PARKED_CHAIN_SALE_DISCOVERY_STRATEGY = "hybrid";

/** True when the registry value means Flipp lookup only, no retailer page. */
export function saleStrategySkipsRetailerPage(strategy: string | undefined): boolean {
  return (strategy ?? PARKED_CHAIN_SALE_DISCOVERY_STRATEGY) === PARKED_CHAIN_SALE_DISCOVERY_STRATEGY;
}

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

/** Seeded `shopper_ranked` set after Walmart was parked (`048`). */
export const FIXTURE_SHOPPER_RANKED_CHAIN_IDS = [
  "kroger",
  "aldi",
  "publix",
  "food-lion",
  "dollar-general",
  "whole-foods",
  "lidl",
  "target",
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
  saleDiscoveryStrategyByChainId: {
    walmart: PARKED_CHAIN_SALE_DISCOVERY_STRATEGY,
  },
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
  }[],
): ChainMembershipSnapshot {
  return {
    shopperRankedChainIds: rows
      .filter((row) => row.shopperRanked)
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
    saleDiscoveryStrategyByChainId: Object.fromEntries(
      rows
        .filter((row) => row.saleDiscoveryStrategy)
        .map((row) => [row.chainId, row.saleDiscoveryStrategy as string]),
    ),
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
