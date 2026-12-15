/** Nights with at least one priced store before a shopper-ranked chain fails the night. */
export const PRICE_GRADUATION_GOOD_NIGHTS = 3;

export function nightCountsAsPriced(input: {
  status: string;
  syncedCount: number;
  skippedCount: number;
}): boolean {
  if (input.syncedCount > 0) {
    return true;
  }
  if (input.status === "error") {
    return false;
  }
  return input.skippedCount > 0;
}

export function chainsPricedTonight(input: {
  results: ReadonlyArray<{ chain?: string; status: string }>;
  syncSummaries: ReadonlyArray<{
    chain?: string;
    syncedCount: number;
    skippedCount: number;
  }>;
}): string[] {
  const byChain = new Map<string, { status: string; synced: number; skipped: number }>();
  for (const result of input.results) {
    if (!result.chain) {
      continue;
    }
    const current = byChain.get(result.chain) ?? {
      status: result.status,
      synced: 0,
      skipped: 0,
    };
    if (result.status === "error") {
      current.status = "error";
    }
    byChain.set(result.chain, current);
  }
  for (const summary of input.syncSummaries) {
    if (!summary.chain) {
      continue;
    }
    const current = byChain.get(summary.chain) ?? {
      status: "live",
      synced: 0,
      skipped: 0,
    };
    current.synced += summary.syncedCount;
    current.skipped += summary.skippedCount;
    byChain.set(summary.chain, current);
  }
  return [...byChain.entries()]
    .filter(([, row]) =>
      nightCountsAsPriced({
        status: row.status,
        syncedCount: row.synced,
        skippedCount: row.skipped,
      }),
    )
    .map(([chainId]) => chainId)
    .sort();
}

export function graduationProgressAfterNight(input: {
  alreadyGraduated: boolean;
  pricedGoodNights: number;
  pricedTonight: boolean;
}): { pricedGoodNights: number; priceGraduated: boolean } {
  if (input.alreadyGraduated) {
    return {
      pricedGoodNights: input.pricedGoodNights,
      priceGraduated: true,
    };
  }
  const pricedGoodNights = input.pricedTonight
    ? input.pricedGoodNights + 1
    : input.pricedGoodNights;
  return {
    pricedGoodNights,
    priceGraduated: pricedGoodNights >= PRICE_GRADUATION_GOOD_NIGHTS,
  };
}

/**
 * One good night per chain that priced a store and has not graduated.
 * A chain that already graduated is left alone. An error with no saved price
 * does not count.
 */
/** One good night for a chain+group that priced a store and has not graduated. */
export async function recordPricedGroupNights(
  groups: readonly { chain: string; groupKey: string }[],
): Promise<void> {
  const unique = [
    ...new Map(groups.map((group) => [`${group.chain}|${group.groupKey}`, group])).values(),
  ];
  if (unique.length === 0) {
    return;
  }
  const { getDbPool } = await import("@/lib/db");
  await getDbPool().query(
    `
      insert into weekly_ad_group_graduation (chain, group_key, priced_good_nights, price_graduated)
      select chain, group_key, 1, (1 >= $3)
      from unnest($1::text[], $2::text[]) as incoming(chain, group_key)
      on conflict (chain, group_key) do update set
        priced_good_nights = weekly_ad_group_graduation.priced_good_nights + 1,
        price_graduated = (weekly_ad_group_graduation.priced_good_nights + 1) >= $3
      where weekly_ad_group_graduation.price_graduated = false
    `,
    [
      unique.map((group) => group.chain),
      unique.map((group) => group.groupKey),
      PRICE_GRADUATION_GOOD_NIGHTS,
    ],
  );
}

export async function recordPricedNights(chainIds: readonly string[]): Promise<void> {
  if (chainIds.length === 0) {
    return;
  }
  const { getDbPool } = await import("@/lib/db");
  await getDbPool().query(
    `
      update chain_registry
      set
        priced_good_nights = priced_good_nights + 1,
        price_graduated = (priced_good_nights + 1) >= $2
      where chain_id = any($1::text[])
        and price_graduated = false
    `,
    [chainIds, PRICE_GRADUATION_GOOD_NIGHTS],
  );
}
