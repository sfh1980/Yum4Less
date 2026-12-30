import { pageDidNotFullyLoad } from "@/lib/same-ad/same-ad-group";
import type { StorePageAd, StorePageReadStats } from "@/lib/same-ad/same-ad-run";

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

export function sectionReadCounts(
  sections: readonly PublixSectionSnapshot[] | null | undefined,
): { sectionsLoaded: number; sectionsTimedOut: number } {
  if (!sections || sections.length === 0) {
    return { sectionsLoaded: 0, sectionsTimedOut: 0 };
  }
  return {
    sectionsLoaded: sections.filter((section) => section.stop !== "max-wait" && section.cards > 0)
      .length,
    sectionsTimedOut: sections.filter((section) => section.stop === "max-wait").length,
  };
}

function withPageRead(page: StorePageAd, stats: StorePageReadStats): StorePageAd {
  if (page.kind === "stop") {
    return page;
  }
  return { ...page, pageRead: stats };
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
  const prior = latest.kind !== "stop" ? latest.pageRead : undefined;
  return withPageRead(latest, {
    attempts: retries + 1,
    sectionsLoaded: prior?.sectionsLoaded ?? 0,
    sectionsTimedOut: prior?.sectionsTimedOut ?? 0,
    elapsedMs: Math.max(0, now() - started),
    budgetMs: input.budgetMs,
  });
}
