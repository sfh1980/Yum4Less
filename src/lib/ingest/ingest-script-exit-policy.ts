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

/**
 * A group that has not graduated passes failLoud false.
 * Omitted failLoud keeps the chain-level rule.
 */
export function weeklyAdOutcomeFailsNight(input: {
  chain?: string;
  failLoud?: boolean;
  membership?: ChainMembershipSnapshot;
}): boolean {
  if (input.failLoud === false) {
    return false;
  }
  return isWeeklyAdFailLoudChain(input.chain, input.membership);
}

export function shouldFailWeeklyAdIngestExit(input: {
  results: ReadonlyArray<{ status: string; chain?: string; failLoud?: boolean }>;
  syncSummaries: ReadonlyArray<{ failedCount: number; chain?: string; failLoud?: boolean }>;
  membership?: ChainMembershipSnapshot;
}): boolean {
  const membership = input.membership ?? FIXTURE_CHAIN_MEMBERSHIP;
  if (
    input.syncSummaries.some(
      (summary) =>
        summary.failedCount > 0 &&
        weeklyAdOutcomeFailsNight({
          chain: summary.chain,
          failLoud: summary.failLoud,
          membership,
        }),
    )
  ) {
    return true;
  }

  return input.results.some(
    (result) =>
      result.status === "error" &&
      weeklyAdOutcomeFailsNight({
        chain: result.chain,
        failLoud: result.failLoud,
        membership,
      }),
  );
}
