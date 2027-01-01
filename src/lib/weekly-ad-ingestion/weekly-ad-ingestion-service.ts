import type { NearbyStoreSummary } from "@/lib/recommendation-service";
import { pickPrimaryKrogerStoreForWeeklyAdIngestList } from "@/lib/kroger-catalog-canonical";
import {
  enforceFixtureIngestDatabasePolicy,
  isFixtureIngestMode,
} from "@/lib/fixture-ingest-policy";
import { createAldiWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/aldi-weekly-ad-ingestion";
import { createFoodLionWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/food-lion-weekly-ad-ingestion";
import { createPublixWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/publix-weekly-ad-ingestion";
import { createKrogerWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/kroger-weekly-ad-ingestion";
import { createLidlWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/lidl-weekly-ad-ingestion";
import { createDollarGeneralWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/dollar-general-weekly-ad-ingestion";
import { createTargetWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/target-weekly-ad-ingestion";
import { createWholeFoodsWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/whole-foods-weekly-ad-ingestion";
import { createWalmartWeeklyAdIngestionClient } from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-ingestion";
import {
  formatFlippWeeklyAdDetail,
  takeFlippWeeklyAdDiagnostics,
} from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-resolver";
import {
  groupWeeklyAdIngestStoresByChain,
  pickPrimaryWeeklyAdIngestStoreForChain,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingest-store-priority";
import {
  isWeeklyAdChain,
  WEEKLY_AD_CHAINS,
} from "@/lib/weekly-ad-ingestion/weekly-ad-chain-registry";
import { WEEKLY_AD_TRACKED_INGREDIENT_IDS } from "@/lib/weekly-ad-ingestion/weekly-ad-fixture-ingest";
import {
  expandUnmatchedWeeklyAdOffers,
  loadWeeklyAdMatchCatalog,
  trackedIngredientIdsFromCatalog,
} from "@/lib/weekly-ad-ingestion/weekly-ad-match-catalog";
import type {
  WeeklyAdChain,
  WeeklyAdIngestionClient,
  WeeklyAdIngestionResult,
  WeeklyAdOfferSyncSummary,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";
import { tryDiscoveredChainFlyers } from "@/lib/weekly-ad-ingestion/discovered-chain-flyer";
import { rejectPendingReviewsMatchingJunk } from "@/lib/owner/ingredient-review-repository";
import { purgeStaleRankedPriceObservations } from "@/lib/price-observation-writes";
import { loadRuntimeTimeoutSettings } from "@/lib/runtime-timeout-settings";
import { withChainTimeBudget } from "@/lib/weekly-ad-ingestion/weekly-ad-chain-budget";
import { logServerError } from "@/lib/server-log";
import { sanitizeWeeklyAdFailureReason } from "@/lib/weekly-ad-ingestion/weekly-ad-failure-reason";
import { recordWeeklyAdRunStats } from "@/lib/weekly-ad-ingestion/weekly-ad-run-stats";
import {
  chooseWeeklyAdRunMissReason,
  readEarlyAdShare,
} from "@/lib/weekly-ad-ingestion/weekly-ad-run-reasons";
import {
  readWeeklyAdFlyerHash,
  recordWeeklyAdPriceMissReason,
} from "@/lib/weekly-ad-ingestion/weekly-ad-flyer-hash";
import { executeWeeklyAdGroupPlan } from "@/lib/weekly-ad-ingestion/weekly-ad-group-execute";
import type { WeeklyAdGroupReport } from "@/lib/weekly-ad-ingestion/weekly-ad-group-execute";
import type { PlannedAdGroup } from "@/lib/weekly-ad-ingestion/weekly-ad-group-plan";
import {
  getWeeklyAdIngestionStatusSummaries,
  syncWeeklyAdOffersToPriceObservations,
} from "@/lib/weekly-ad-ingestion/weekly-ad-offer-sync";
import {
  flyerZipClusterMemberSet,
  storeSharesFlyerZipCluster,
} from "@/lib/geo/active-zip-clusters";

export type WeeklyAdIngestFlyerCluster = {
  activeZipCodes: readonly string[];
  touchingByActiveZip: ReadonlyMap<string, readonly string[]>;
  admittingZipCodesByStoreId: ReadonlyMap<string, readonly string[]>;
};

export { WEEKLY_AD_CHAINS, isWeeklyAdChain };

function requireWeeklyAdZipCode(zipCode: string | undefined): string {
  const trimmed = zipCode?.trim() ?? "";
  if (!/^\d{5}$/.test(trimmed)) {
    throw new Error(
      "Weekly-ad ingest requires a 5-digit zipCode; there is no default market ZIP.",
    );
  }
  return trimmed;
}

export function getWeeklyAdIngestionClients(): WeeklyAdIngestionClient[] {
  return [
    createAldiWeeklyAdIngestionClient(),
    createFoodLionWeeklyAdIngestionClient(),
    createPublixWeeklyAdIngestionClient(),
    createKrogerWeeklyAdIngestionClient(),
    createWalmartWeeklyAdIngestionClient(),
    createLidlWeeklyAdIngestionClient(),
    createDollarGeneralWeeklyAdIngestionClient(),
    createTargetWeeklyAdIngestionClient(),
    createWholeFoodsWeeklyAdIngestionClient(),
  ];
}

export function getWeeklyAdIngestionClient(
  chain: WeeklyAdChain,
): WeeklyAdIngestionClient | undefined {
  return getWeeklyAdIngestionClients().find((client) => client.chain === chain);
}

export async function runWeeklyAdIngestionForStores(input: {
  nearbyStores: Pick<NearbyStoreSummary, "id" | "name" | "chain">[];
  zipCode: string;
  persistToDatabase?: boolean;
  /**
   * When set, a store receives this flyer's prices only if one ZIP that
   * admitted it is in the same connected cluster as zipCode. Omit it and
   * every nearby store is priced, which is what the existing tests cover.
   */
  flyerCluster?: WeeklyAdIngestFlyerCluster;
  /** When set, the opening purge deletes only this source_name. */
  purgeSourceName?: string;
  /**
   * When set, each item is one ad group. Fetch items call the chain once.
   * Copy items reuse that chain's anchor fetch. Skip items are not priced.
   */
  groupPlan?: readonly PlannedAdGroup[];
}): Promise<{
  results: WeeklyAdIngestionResult[];
  syncSummaries: WeeklyAdOfferSyncSummary[];
  groupReports?: WeeklyAdGroupReport[];
}> {
  const catalog = await loadWeeklyAdMatchCatalog();
  const trackedIngredientIds = isFixtureIngestMode()
    ? WEEKLY_AD_TRACKED_INGREDIENT_IDS
    : trackedIngredientIdsFromCatalog(catalog);
  const zipCode = requireWeeklyAdZipCode(input.zipCode);
  const results: WeeklyAdIngestionResult[] = [];
  const syncSummaries: WeeklyAdOfferSyncSummary[] = [];
  const catalogFields = {
    catalogIngredients: catalog.ingredients,
    extraSearchTermsByIngredientId: catalog.extraSearchTermsByIngredientId,
  };
  const chainBudgetMs = (await loadRuntimeTimeoutSettings()).chainBudgetMs;

  if (input.persistToDatabase) {
    enforceFixtureIngestDatabasePolicy();
    await purgeStaleRankedPriceObservations(
      input.purgeSourceName ? { sourceName: input.purgeSourceName } : undefined,
    );
  }

  const nearbyStores = input.groupPlan
    ? [...input.nearbyStores]
    : storesPricedFromFlyerCluster(input.nearbyStores, input.flyerCluster, zipCode);
  if (!input.groupPlan && input.flyerCluster && nearbyStores.length !== input.nearbyStores.length) {
    console.info(
      `[weekly-ad] flyer ZIP ${zipCode} cluster keeps ${nearbyStores.length} store(s); skipped ${input.nearbyStores.length - nearbyStores.length} outside the cluster.`,
    );
  }

  if (input.groupPlan) {
    const storesById = new Map(nearbyStores.map((store) => [store.id, store]));
    const planned = await executeWeeklyAdGroupPlan({
      plan: input.groupPlan,
      stores: nearbyStores,
      ingest: async (item, store) => {
        if (!isWeeklyAdChain(item.chain)) {
          throw new Error(`No weekly-ad client for ${item.chain}.`);
        }
        const client = getWeeklyAdIngestionClient(item.chain);
        if (!client) {
          throw new Error(`No weekly-ad client for ${item.chain}.`);
        }
        const named = storesById.get(store.id) ?? store;
        const chain = item.chain;
        const result = await withChainTimeBudget(chain, chainBudgetMs, () =>
          client.ingestWeeklyAd({
            chain,
            storeId: named.id,
            storeName: named.name,
            zipCode: requireWeeklyAdZipCode(item.zipCode),
            trackedIngredientIds,
            ...catalogFields,
          }),
        );
        result.offers = await expandUnmatchedWeeklyAdOffers({
          chain,
          offers: result.offers,
          catalog,
          persist: Boolean(input.persistToDatabase),
        });
        attachFlippFailureDetail(item.chain, result);
        result.failLoud = item.failLoud;
        return result;
      },
      syncStores: async (item, result) => {
        if (!isWeeklyAdChain(item.chain)) {
          return [];
        }
        if (input.persistToDatabase && result.status === "error") {
          await recordWeeklyAdPriceMissReason({
            chain: item.chain,
            reason: "fetch-failed",
            groupKey: item.hashGroupKey,
          });
        }
        const targets = item.storeIds
          .map((id) => storesById.get(id))
          .filter((store): store is (typeof nearbyStores)[number] => Boolean(store));
        const summaries =
          !input.persistToDatabase || result.offers.length === 0 || targets.length === 0
            ? []
            : await syncWeeklyAdResultAcrossStores({
                chain: item.chain,
                result,
                stores: targets,
                flyerGroupKey: item.hashGroupKey,
              });
        if (input.persistToDatabase && result.thinPage) {
          await recordWeeklyAdPriceMissReason({
            chain: item.chain,
            reason: "thin-page",
            groupKey: item.hashGroupKey,
          });
        }
        await recordNoFlyerMiss(result, Boolean(input.persistToDatabase), item.hashGroupKey);
        return summaries;
      },
    });
    results.push(...planned.results);
    syncSummaries.push(...planned.syncSummaries);
    for (const result of planned.results) {
      const summaries = planned.syncSummaries.filter((summary) => summary.chain === result.chain);
      await rememberWeeklyAdChainRun({
        result,
        summaries,
        startedMs: Date.now(),
      });
    }
    await finishWeeklyAdIngest({
      persist: Boolean(input.persistToDatabase),
      zipCode,
      stores: nearbyStores,
      trackedIngredientIds,
    });
    return {
      results,
      syncSummaries,
      groupReports: planned.groupReports,
    };
  }

  const krogerStores = nearbyStores.filter((store) => store.chain === "kroger");
  const nonKrogerStores = nearbyStores.filter((store) => store.chain !== "kroger");

  if (krogerStores.length > 0) {
    const startedMs = Date.now();
    const summaryStart = syncSummaries.length;
    try {
      const krogerClient = getWeeklyAdIngestionClient("kroger");
      if (krogerClient) {
        const primaryStore = pickPrimaryKrogerStoreForWeeklyAdIngestList(krogerStores);
        const result = await withChainTimeBudget("kroger", chainBudgetMs, () =>
          krogerClient.ingestWeeklyAd({
            chain: "kroger",
            storeId: primaryStore.id,
            storeName: primaryStore.name,
            zipCode,
            trackedIngredientIds,
            ...catalogFields,
          }),
        );
        result.offers = await expandUnmatchedWeeklyAdOffers({
          chain: "kroger",
          offers: result.offers,
          catalog,
          persist: Boolean(input.persistToDatabase),
        });

        if (input.persistToDatabase && result.offers.length > 0) {
          syncSummaries.push(
            ...(await syncWeeklyAdResultAcrossStores({
              chain: "kroger",
              result,
              stores: krogerStores,
            })),
          );
        }
        if (input.persistToDatabase && result.thinPage) {
          await recordWeeklyAdPriceMissReason({
            chain: "kroger",
            reason: "thin-page",
          });
        }
        await recordNoFlyerMiss(result, Boolean(input.persistToDatabase));
        results.push(result);
        await rememberWeeklyAdChainRun({
          result,
          summaries: syncSummaries.slice(summaryStart),
          startedMs,
        });
      }
    } catch (error) {
      const result = await weeklyAdChainTurnFailure({
        chain: "kroger",
        error,
        persist: Boolean(input.persistToDatabase),
      });
      results.push(result);
      await rememberWeeklyAdChainRun({ result, summaries: [], startedMs });
    }
  }

  for (const [chain, chainStores] of groupWeeklyAdIngestStoresByChain(nonKrogerStores)) {
    if (!isWeeklyAdChain(chain)) {
      continue;
    }

    const client = getWeeklyAdIngestionClient(chain);
    if (!client) {
      continue;
    }

    const startedMs = Date.now();
    const summaryStart = syncSummaries.length;
    try {
      const primaryStore = pickPrimaryWeeklyAdIngestStoreForChain(chainStores);
      const result = await withChainTimeBudget(chain, chainBudgetMs, () =>
        client.ingestWeeklyAd({
          chain,
          storeId: primaryStore.id,
          storeName: primaryStore.name,
          zipCode,
          trackedIngredientIds,
          ...catalogFields,
        }),
      );
      result.offers = await expandUnmatchedWeeklyAdOffers({
        chain,
        offers: result.offers,
        catalog,
        persist: Boolean(input.persistToDatabase),
      });
      attachFlippFailureDetail(chain, result);

      if (input.persistToDatabase && result.offers.length > 0) {
        syncSummaries.push(
          ...(await syncWeeklyAdResultAcrossStores({
            chain,
            result,
            stores: chainStores,
          })),
        );
      }
      if (input.persistToDatabase && result.thinPage) {
        await recordWeeklyAdPriceMissReason({
          chain,
          reason: "thin-page",
        });
      }
      await recordNoFlyerMiss(result, Boolean(input.persistToDatabase));
      results.push(result);
      await rememberWeeklyAdChainRun({
        result,
        summaries: syncSummaries.slice(summaryStart),
        startedMs,
      });
    } catch (error) {
      const result = await weeklyAdChainTurnFailure({
        chain,
        error,
        persist: Boolean(input.persistToDatabase),
      });
      attachFlippFailureDetail(chain, result);
      results.push(result);
      await rememberWeeklyAdChainRun({ result, summaries: [], startedMs });
    }
  }

  await finishWeeklyAdIngest({
    persist: Boolean(input.persistToDatabase),
    zipCode,
    stores: nearbyStores,
    trackedIngredientIds,
  });

  return { results, syncSummaries };
}

async function finishWeeklyAdIngest(input: {
  persist: boolean;
  zipCode: string;
  stores: readonly { id: string; name: string }[];
  trackedIngredientIds: string[];
}): Promise<void> {
  if (!input.persist || isFixtureIngestMode()) {
    return;
  }
  await tryDiscoveredChainFlyers({
    zipCode: input.zipCode,
    stores: input.stores,
    trackedIngredientIds: input.trackedIngredientIds,
  });
  try {
    const heal = await rejectPendingReviewsMatchingJunk();
    if (heal.rejected > 0) {
      console.info(
        `[weekly-ad] rejected ${heal.rejected} pending junk review(s) of ${heal.scanned} scanned`,
      );
    }
  } catch (error) {
    logServerError("weekly-ad-ingest.reject-pending-junk", error);
  }
}

export async function getWeeklyAdIngestionMarketSummaries(input: {
  storeIds: string[];
}) {
  return getWeeklyAdIngestionStatusSummaries(input);
}

async function rememberWeeklyAdChainRun(input: {
  result: WeeklyAdIngestionResult;
  summaries: readonly WeeklyAdOfferSyncSummary[];
  startedMs: number;
}): Promise<void> {
  await recordWeeklyAdRunStats({
    chain: input.result.chain,
    status: input.result.status,
    cardsSeen: input.result.rawCardCount ?? null,
    offersParsed: input.result.scrapeOfferCount ?? null,
    matched: input.result.offers.filter((offer) => offer.ingredientId).length,
    rowsWritten: input.summaries.reduce((sum, row) => sum + row.syncedCount, 0),
    rowsSkipped: input.summaries.reduce((sum, row) => sum + row.skippedCount, 0),
    rowsFailed: input.summaries.reduce((sum, row) => sum + row.failedCount, 0),
    secondsTaken: (Date.now() - input.startedMs) / 1000,
    thinReason: input.result.thinReason ?? null,
    missReason: chooseWeeklyAdRunMissReason({
      noFlyer: input.result.noFlyer === true,
      missDetail: input.result.missDetail ?? null,
      offers: input.result.offers,
      now: new Date(),
      earlyAdShare: readEarlyAdShare(),
    }),
  });
}

async function recordNoFlyerMiss(
  result: WeeklyAdIngestionResult,
  persist: boolean,
  groupKey?: string,
): Promise<void> {
  if (!persist || result.noFlyer !== true) {
    return;
  }
  await recordWeeklyAdPriceMissReason({
    chain: result.chain,
    reason: "flyer-not-published",
    groupKey,
  });
}

/**
 * One chain's throw must not skip the chains after it. The result stays
 * status "error" so the existing fail-loud exit still sees a ranked failure.
 */
async function weeklyAdChainTurnFailure(input: {
  chain: WeeklyAdChain;
  error: unknown;
  persist: boolean;
}): Promise<WeeklyAdIngestionResult> {
  logServerError("weekly-ad-ingest.chain", input.error, { chain: input.chain });
  if (input.persist) {
    await recordWeeklyAdPriceMissReason({
      chain: input.chain,
      reason: "fetch-failed",
    });
  }
  const rawMessage =
    input.error instanceof Error ? input.error.message : "Weekly-ad chain failed.";
  const missDetail = sanitizeWeeklyAdFailureReason(rawMessage);
  console.info(`[nightly] [${input.chain}] chain failed: ${missDetail}`);
  return {
    chain: input.chain,
    label: `${input.chain} weekly ad ingestion`,
    status: "error",
    provenance: "weekly-ad-scrape",
    retrievalMode: "none",
    configured: true,
    fallbackUsed: false,
    offers: [],
    missDetail,
    message: missDetail,
    fetchedAt: new Date().toISOString(),
    termsNote: "Weekly-ad prices are directional until verified in store.",
  };
}

/** Flipp counts for any chain that ended in error and did not write its own line. */
function attachFlippFailureDetail(
  chain: WeeklyAdChain,
  result: WeeklyAdIngestionResult,
): void {
  const diagnostics = takeFlippWeeklyAdDiagnostics(chain);
  if (!diagnostics) {
    return;
  }
  if (result.status === "error" && !result.failureDetail) {
    result.failureDetail = formatFlippWeeklyAdDetail(diagnostics);
  }
}

function storesPricedFromFlyerCluster<T extends { id: string }>(
  stores: readonly T[],
  flyerCluster: WeeklyAdIngestFlyerCluster | undefined,
  fetchedZipCode: string,
): T[] {
  if (!flyerCluster) {
    return [...stores];
  }
  const members = flyerZipClusterMemberSet({
    flyerZipCode: fetchedZipCode,
    activeZipCodes: flyerCluster.activeZipCodes,
    touchingByActiveZip: flyerCluster.touchingByActiveZip,
  });
  return stores.filter((store) =>
    storeSharesFlyerZipCluster({
      admittingZipCodes: flyerCluster.admittingZipCodesByStoreId.get(store.id) ?? [],
      flyerCluster: members,
    }),
  );
}

/** One chain hash, read before any store write, then one persist decision per store. */
async function syncWeeklyAdResultAcrossStores(input: {
  chain: WeeklyAdChain;
  result: WeeklyAdIngestionResult;
  stores: Array<{ id: string }>;
  flyerGroupKey?: string;
}): Promise<WeeklyAdOfferSyncSummary[]> {
  const previousFlyerHash = input.flyerGroupKey
    ? await readWeeklyAdFlyerHash(input.chain, input.flyerGroupKey)
    : await readWeeklyAdFlyerHash(input.chain);
  const summaries: WeeklyAdOfferSyncSummary[] = [];
  for (const targetStore of input.stores) {
    summaries.push(
      await syncWeeklyAdOffersToPriceObservations({
        result: {
          ...input.result,
          offers: input.result.offers.map((offer) => ({
            ...offer,
            storeId: targetStore.id,
          })),
        },
        previousFlyerHash,
        ...(input.flyerGroupKey ? { flyerGroupKey: input.flyerGroupKey } : {}),
      }),
    );
  }
  return summaries;
}
