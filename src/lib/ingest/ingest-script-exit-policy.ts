import {
  FIXTURE_CHAIN_MEMBERSHIP,
  isShopperRankedChain,
  type ChainMembershipSnapshot,
} from "@/lib/chain-membership";

export function shouldFailProviderPriceSyncExit(
  summaries: ReadonlyArray<{ failedCount: number }>,
): boolean {
  return summaries.some((summary) => summary.failedCount > 0);
}

/**
 * Weekly-ad errors on an unranked chain do not fail the night.
 * A shopper-ranked chain that has not yet priced a store on three nights
 * is also a report line. After that, the same error fails the night.
 * Missing `chain` on an error or persist failure stays fail-loud.
 * A snapshot with no graduation list treats every shopper-ranked chain as graduated.
 */
export function isWeeklyAdFailLoudChain(
  chain: string | undefined,
  membership: ChainMembershipSnapshot = FIXTURE_CHAIN_MEMBERSHIP,
): boolean {
  if (!chain) {
    return true;
  }
  if (!isShopperRankedChain(membership, chain)) {
    return false;
  }
  if (!membership.priceGraduatedChainIds) {
    return true;
  }
  return membership.priceGraduatedChainIds.includes(chain);
}

export function shouldFailWeeklyAdIngestExit(input: {
  results: ReadonlyArray<{ status: string; chain?: string }>;
  syncSummaries: ReadonlyArray<{ failedCount: number; chain?: string }>;
  membership?: ChainMembershipSnapshot;
}): boolean {
  const membership = input.membership ?? FIXTURE_CHAIN_MEMBERSHIP;
  if (
    input.syncSummaries.some(
      (summary) =>
        summary.failedCount > 0 &&
        isWeeklyAdFailLoudChain(summary.chain, membership),
    )
  ) {
    return true;
  }

  return input.results.some(
    (result) =>
      result.status === "error" && isWeeklyAdFailLoudChain(result.chain, membership),
  );
}
