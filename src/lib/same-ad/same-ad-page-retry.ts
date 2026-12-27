import { pageDidNotFullyLoad } from "@/lib/same-ad/same-ad-group";
import type { StorePageAd } from "@/lib/same-ad/same-ad-run";

export type PublixSectionSnapshot = {
  stop: string;
  cards: number;
};

/** A max-wait, a zero-card section, or a missing section log is unfinished. */
export function publixPageIsPartial(
  sections: readonly PublixSectionSnapshot[] | null | undefined,
): boolean {
  if (!sections || sections.length === 0) {
    return true;
  }
  return pageDidNotFullyLoad(sections);
}

/**
 * Re-read a partial Publix page until it finishes, the retry count is spent,
 * or the time budget from same_ad_settings runs out.
 * A page that is still partial stays partial. It is never treated as same.
 */
export async function readStorePageWithRetries(input: {
  read: () => Promise<StorePageAd>;
  retryLimit: number;
  budgetMs: number;
  now?: () => number;
}): Promise<StorePageAd> {
  const now = input.now ?? Date.now;
  const started = now();
  let latest = await input.read();
  let retries = 0;
  while (
    latest.kind === "ad" &&
    latest.fullyLoaded === false &&
    retries < input.retryLimit &&
    now() - started < input.budgetMs
  ) {
    retries += 1;
    latest = await input.read();
  }
  return latest;
}
