export const SAME_AD_AS_ANCHOR_NOT_CHECKED = "not checked yet" as const;

export const SAME_AD_AS_ANCHOR_VALUES = [
  "same",
  "different",
  "missing",
  "unconfirmed",
  SAME_AD_AS_ANCHOR_NOT_CHECKED,
] as const;

export type SameAdAsAnchor = (typeof SAME_AD_AS_ANCHOR_VALUES)[number];

export const IN_FLYER_CLUSTER_LABEL = "in the flyer cluster";
export const OUTSIDE_FLYER_CLUSTER_LABEL = "outside the flyer cluster";

export const AREA_READINESS_GAPS = [
  "no pin",
  "pin not in stores",
  "no adapter",
  "parked",
  "outside cluster",
  "rows in but gates not passed",
] as const;

export type AreaReadinessGap = (typeof AREA_READINESS_GAPS)[number];

export type AreaReadinessAdapter = "working" | "parked" | "none";

export type AreaReadinessRegistryChain = {
  chainId: string;
  displayName: string;
  weeklyAdEligible: boolean;
  shopperRanked: boolean;
  officialPricingAdapter: string | null;
  sortOrder: number;
};

export type AreaReadinessPin = {
  id: string;
  chainId: string | null;
  /** `stores.id` for this pin, or the locator row it shares a building with. */
  storeId: string | null;
};

export type AreaReadinessStore = {
  id: string;
  chainId: string | null;
  freshPriceRows: number;
  gatesPassed: boolean;
};

export type AreaReadinessChainRow = {
  chainId: string;
  displayName: string;
  pinCount: number;
  storeCount: number;
  adapter: AreaReadinessAdapter;
  freshPriceRows: number;
  sameAdAsAnchor: SameAdAsAnchor;
  /** Same-ad content group for this ZIP, or a gap word when the check has no group. */
  adGroup: string;
  gap: AreaReadinessGap | null;
};

export type AreaReadinessZip = {
  zipCode: string;
  densityClass: string | null;
  radiusMiles: number;
  groceryPinCount: number;
  storeCount: number;
  cluster: typeof IN_FLYER_CLUSTER_LABEL | typeof OUTSIDE_FLYER_CLUSTER_LABEL;
  chains: AreaReadinessChainRow[];
};

export function chainHasWorkingAdapter(chain: {
  weeklyAdEligible: boolean;
  officialPricingAdapter: string | null;
}): boolean {
  return chain.weeklyAdEligible || Boolean(chain.officialPricingAdapter?.trim());
}

export function readinessGapForChain(input: {
  pinCount: number;
  pinsInStores: number;
  hasWorkingAdapter: boolean;
  parked: boolean;
  outsideCluster: boolean;
  freshPriceRows: number;
  gatesPassed: boolean;
}): AreaReadinessGap | null {
  if (input.pinCount === 0 && input.pinsInStores === 0) {
    return "no pin";
  }
  if (input.pinCount > 0 && input.pinsInStores === 0) {
    return "pin not in stores";
  }
  if (!input.hasWorkingAdapter) {
    return "no adapter";
  }
  if (input.parked) {
    return "parked";
  }
  if (input.outsideCluster) {
    return "outside cluster";
  }
  if (input.freshPriceRows > 0 && !input.gatesPassed) {
    return "rows in but gates not passed";
  }
  return null;
}

const NO_CHAIN_ID = "no chain";

function adapterFor(chain: AreaReadinessRegistryChain | undefined): AreaReadinessAdapter {
  if (!chain || !chainHasWorkingAdapter(chain)) {
    return "none";
  }
  return chain.shopperRanked ? "working" : "parked";
}

/**
 * One readiness row for an active ZIP. Chain facts come from `chain_registry`
 * rows passed in. "Same ad as anchor" uses a saved check when one exists.
 */
export function buildAreaReadinessZip(input: {
  zipCode: string;
  densityClass: string | null;
  radiusMiles: number;
  inFlyerCluster: boolean;
  pins: readonly AreaReadinessPin[];
  stores: readonly AreaReadinessStore[];
  registry: readonly AreaReadinessRegistryChain[];
  sameAdByChain?: ReadonlyMap<string, SameAdAsAnchor>;
  adGroupByChain?: ReadonlyMap<string, string>;
}): AreaReadinessZip {
  const registryById = new Map(input.registry.map((chain) => [chain.chainId, chain]));
  const chainIds = new Set<string>();
  for (const chain of input.registry) {
    if (chainHasWorkingAdapter(chain)) {
      chainIds.add(chain.chainId);
    }
  }
  for (const pin of input.pins) {
    chainIds.add(pin.chainId ?? NO_CHAIN_ID);
  }
  for (const store of input.stores) {
    chainIds.add(store.chainId ?? NO_CHAIN_ID);
  }

  const outsideCluster = !input.inFlyerCluster;
  const chains: AreaReadinessChainRow[] = [];
  for (const chainId of chainIds) {
    const registry = chainId === NO_CHAIN_ID ? undefined : registryById.get(chainId);
    const pins = input.pins.filter((pin) => (pin.chainId ?? NO_CHAIN_ID) === chainId);
    const stores = input.stores.filter((store) => (store.chainId ?? NO_CHAIN_ID) === chainId);
    const pinsInStores = pins.filter((pin) => pin.storeId !== null).length;
    const freshPriceRows = stores.reduce((sum, store) => sum + store.freshPriceRows, 0);
    const gatesPassed = stores.some((store) => store.gatesPassed);
    const hasWorkingAdapter = registry ? chainHasWorkingAdapter(registry) : false;
    const parked = hasWorkingAdapter && registry?.shopperRanked === false;
    chains.push({
      chainId,
      displayName: registry?.displayName ?? NO_CHAIN_ID,
      pinCount: pins.length,
      storeCount: pinsInStores,
      adapter: adapterFor(registry),
      freshPriceRows,
      sameAdAsAnchor:
        input.sameAdByChain?.get(chainId) ?? SAME_AD_AS_ANCHOR_NOT_CHECKED,
      adGroup: input.adGroupByChain?.get(chainId) ?? SAME_AD_AS_ANCHOR_NOT_CHECKED,
      gap: readinessGapForChain({
        pinCount: pins.length,
        pinsInStores,
        hasWorkingAdapter,
        parked,
        outsideCluster,
        freshPriceRows,
        gatesPassed,
      }),
    });
  }

  chains.sort((left, right) => {
    if (left.chainId === NO_CHAIN_ID) {
      return 1;
    }
    if (right.chainId === NO_CHAIN_ID) {
      return -1;
    }
    const leftOrder = registryById.get(left.chainId)?.sortOrder ?? 1000;
    const rightOrder = registryById.get(right.chainId)?.sortOrder ?? 1000;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    return left.displayName.localeCompare(right.displayName);
  });

  const storeIds = new Set<string>();
  for (const pin of input.pins) {
    if (pin.storeId) {
      storeIds.add(pin.storeId);
    }
  }

  return {
    zipCode: input.zipCode,
    densityClass: input.densityClass,
    radiusMiles: input.radiusMiles,
    groceryPinCount: input.pins.length,
    storeCount: storeIds.size,
    cluster: input.inFlyerCluster ? IN_FLYER_CLUSTER_LABEL : OUTSIDE_FLYER_CLUSTER_LABEL,
    chains,
  };
}
