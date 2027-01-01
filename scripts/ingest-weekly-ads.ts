import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readBusinessTimeZone } from "@/lib/business-time-zone";
import {
  flyerZipClusterMemberSet,
  weeklyAdTouchingZipFailureMessage,
} from "@/lib/geo/active-zip-clusters";
import { getDbPool } from "@/lib/db";
import { queryRankedPriceFreshness } from "@/lib/ingest/ingest-freshness-heartbeat";
import { priceSourceFreshnessKind } from "@/lib/owner/morning-chain-prices";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import { failIngestJobByKind } from "@/lib/ingest-jobs";
import { rememberIngestZipGeocode } from "@/lib/zip-geocode-cache";
import { resolveLocationInput } from "@/lib/location-resolution";
import { getMarketDataSnapshot } from "@/lib/market-repository";
import { buildWeeklyAdIngestStoreCandidates } from "@/lib/ingest/weekly-ad-ingest-store-selection";
import { resolveScheduledIngestZipCodes } from "@/lib/store-catalog-sync";
import {
  filterStoresInActiveZipScope,
  loadActiveZipScopeSnapshot,
  storeBelongsToActiveZip,
} from "@/lib/active-zip-scope";
import {
  getWeeklyAdIngestionClients,
  isWeeklyAdChain,
  runWeeklyAdIngestionForStores,
  type WeeklyAdIngestFlyerCluster,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-service";
import { loadEnvLocal } from "@/lib/load-env-local";
import { enforceFixtureIngestDatabasePolicy } from "@/lib/fixture-ingest-policy";
import {
  shouldFailWeeklyAdIngestExit,
  weeklyAdOutcomeFailsNight,
} from "@/lib/ingest/ingest-script-exit-policy";
import {
  chainsPricedTonight,
  recordPricedGroupNights,
  recordPricedNights,
} from "@/lib/chain-price-graduation";
import { resolveNightlyAnchorStoreIds } from "@/lib/weekly-ad-ingestion/nightly-anchor-store";
import { formatWeeklyAdGroupDetailLine } from "@/lib/weekly-ad-ingestion/weekly-ad-group-plan";
import {
  loadWeeklyAdGroupPlan,
  saveWeeklyAdGroupRuns,
} from "@/lib/weekly-ad-ingestion/weekly-ad-group-repository";
import { groceryMergeChainsFromRegistry } from "@/lib/grocery-file-same-chain-merge";
import { loadChainMembership } from "@/lib/chain-membership-repository";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import {
  getWeeklyAdSourceName,
  type WeeklyAdChain,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";
import {
  readWeeklyAdOnlyChain,
  storesForWeeklyAdOnlyChain,
} from "@/lib/weekly-ad-ingestion/weekly-ad-only-chain";
import {
  bumpWeeklyAdRetryCount,
  noteWeeklyAdThinResult,
  parseWeeklyAdRetryState,
  readWeeklyAdRetryMaxPerDay,
  selectWeeklyAdRetryChain,
  weeklyAdRetryDate,
  weeklyAdRetrySkipMessage,
  weeklyAdThinSignature,
  type WeeklyAdRetryState,
} from "@/lib/weekly-ad-ingestion/weekly-ad-retry";
import { acquireWeeklyAdIngestLock } from "@/lib/weekly-ad-ingestion/weekly-ad-ingest-lock";
import { readWeeklyAdThinPageChains } from "@/lib/weekly-ad-ingestion/weekly-ad-flyer-hash";
import { formatWeeklyAdSettingsLine } from "@/lib/weekly-ad-ingestion/weekly-ad-settings";

loadEnvLocal();
process.env.YUM4LESS_DB_POOL = "ingest";

async function main() {
  readBusinessTimeZone();
  const requestedChain = readWeeklyAdOnlyChain(process.argv);
  const retryStale = process.argv.includes("--retry-stale");
  if (retryStale && requestedChain) {
    throw new Error("--retry-stale chooses the chain. Do not also pass --chain.");
  }
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL =
      "postgresql://postgres:postgres@localhost:5433/yum4less_dev";
  }

  const { loadRuntimeTimeoutSettings } = await import(
    "@/lib/runtime-timeout-settings"
  );
  const timeouts = await loadRuntimeTimeoutSettings();
  const ingestLock = await acquireWeeklyAdIngestLock({
    connectionString: process.env.DATABASE_URL,
    wait: !retryStale,
    waitTimeoutMs: timeouts.ingestLockWaitMs,
  });
  if (!ingestLock.acquired) {
    if (ingestLock.reason === "timeout") {
      console.log(
        "[weekly-ad] lock wait timed out; another weekly-ad ingest is still running. The next worker can retry.",
      );
    } else {
      console.log(
        "[weekly-ad-retry] skipped; a weekly-ad ingest is already running.",
      );
    }
    process.exit(0);
  }

  try {
  console.info(formatWeeklyAdSettingsLine());
  enforceFixtureIngestDatabasePolicy();

  const membership = await loadChainMembership();
  if (membership.shopperRankedChainIds.length === 0) {
    console.error(
      "chain_registry has no shopper_ranked rows. Apply db/init/026+ or check membership before weekly-ad ingest.",
    );
    process.exit(1);
  }

  const zipCodes = await resolveScheduledIngestZipCodes();
  const { snapshot } = await getMarketDataSnapshot();
  const sourceStoreIdById = new Map(
    snapshot.stores.flatMap((store) =>
      store.sourceStoreId ? [[store.id, store.sourceStoreId] as const] : [],
    ),
  );

  const mergeChains = groceryMergeChainsFromRegistry(await listChainRegistry());
  const scope = await loadActiveZipScopeSnapshot(undefined, {
    job: "weekly-ad",
    persistGuard: true,
  });
  if (!scope.ok) {
    console.error(`Weekly-ad ingest stopped: ${scope.reason}`);
    process.exit(1);
  }
  const weeklyAdCandidates = filterStoresInActiveZipScope(
    buildWeeklyAdIngestStoreCandidates(snapshot.stores, mergeChains),
    scope,
    "weekly-ad",
  );

  const allResults: Awaited<
    ReturnType<typeof runWeeklyAdIngestionForStores>
  >["results"] = [];
  const allSyncSummaries: Awaited<
    ReturnType<typeof runWeeklyAdIngestionForStores>
  >["syncSummaries"] = [];

  const admittedById = new Map<
    string,
    {
      id: string;
      name: string;
      chain: (typeof weeklyAdCandidates)[number]["chain"];
      admittingZipCodes: Set<string>;
    }
  >();
  let flyerZipCode: string | undefined;

  for (const zipCode of zipCodes) {
    const locationResult = await resolveLocationInput({ zipCode });

    if (!locationResult.ok) {
      console.warn(
        `Skipping weekly-ad ingest for ZIP ${zipCode}: ${locationResult.error}`,
      );
      continue;
    }

    await rememberIngestZipGeocode({
      ...locationResult.location,
      zipCode,
    });

    const nearbyStores = weeklyAdCandidates.filter((store) =>
      storeBelongsToActiveZip(store, zipCode, scope),
    );

    console.log(
      `Admitting ${nearbyStores.length} weekly-ad store(s) whose postal code is active ZIP ${zipCode}...`,
    );

    for (const store of nearbyStores) {
      const existing = admittedById.get(store.id);
      if (existing) {
        existing.admittingZipCodes.add(zipCode);
        continue;
      }
      admittedById.set(store.id, {
        id: store.id,
        name: store.name,
        chain: store.chain,
        admittingZipCodes: new Set([zipCode]),
      });
    }
    flyerZipCode ??= zipCode;
  }

  const admittedStores = [...admittedById.values()].map(({ id, name, chain }) => ({
    id,
    name,
    chain,
  }));
  let runStores = admittedStores;
  let purgeSourceName: string | undefined;
  let retryChain: WeeklyAdChain | null = null;
  const singleChain = Boolean(requestedChain) || retryStale;
  if (requestedChain) {
    runStores = storesForWeeklyAdOnlyChain(admittedStores, requestedChain);
    if (runStores.length === 0) {
      console.error(`No admitted ${requestedChain} store. Weekly-ad wrote nothing.`);
      process.exit(1);
    }
    purgeSourceName = getWeeklyAdSourceName(requestedChain);
    console.log(
      `${requestedChain}-only weekly-ad for ${runStores.length} admitted store(s) (ZIP ${flyerZipCode}). No ingest_jobs row. Stale-row purge is limited to ${purgeSourceName}.`,
    );
  } else if (retryStale) {
    const retry = await chooseStaleWeeklyAdChain(admittedStores);
    const choice = retry.choice;
    retryChain = choice;
    if (!choice || !flyerZipCode) {
      console.log(`[nightly] ${retry.skipMessage}`);
      process.exit(0);
    }
    runStores = admittedStores.filter((store) => store.chain === choice);
    purgeSourceName = getWeeklyAdSourceName(choice);
    console.log(
      `[nightly] [weekly-ad-retry] ${choice} for ${runStores.length} admitted store(s) (ZIP ${flyerZipCode}). No ingest_jobs row. Stale-row purge is limited to ${purgeSourceName}.`,
    );
  } else if (!admittedStores.some((store) => store.chain === "whole-foods")) {
    console.info(
      "[whole-foods] no rows: no admitted store, so the flyer was not fetched",
    );
  }
  if (!singleChain && (runStores.length === 0 || !flyerZipCode)) {
    console.warn(
      "No weekly-ad chain stores in catalog inside the ingest fence. Run map catalog or seed stores first.",
    );
  } else if (flyerZipCode && runStores.length > 0) {
    if (!singleChain) {
      console.log(
        `Fetching each weekly-ad banner once, then fanning out to ${runStores.length} admitted store(s) (ZIP ${flyerZipCode}).`,
      );
    }
    const flyerCluster = await flyerClusterForFetchedZip({
      activeZipCodes: zipCodes,
      admittedById,
      touchJobTable: !singleChain,
    });
    const pricedZipCodes = flyerZipClusterMemberSet({
      flyerZipCode,
      activeZipCodes: zipCodes,
      touchingByActiveZip: flyerCluster.touchingByActiveZip,
    });
    const runIds = new Set(runStores.map((store) => store.id));
    const planStores = [...admittedById.values()].filter((store) => runIds.has(store.id));
    const nightlyAnchorStoreIdByChain = await resolveNightlyAnchorStoreIds({
      zipCode: flyerZipCode,
      rankedChainIds: new Set(membership.shopperRankedChainIds),
      stores: planStores.map((store) => ({
        id: store.id,
        chain: store.chain,
        sourceStoreId: sourceStoreIdById.get(store.id) ?? null,
      })),
      clients: getWeeklyAdIngestionClients(),
    });
    const groupPlan = await loadWeeklyAdGroupPlan({
      anchorZip: flyerZipCode,
      nightlyAnchorStoreIdByChain,
      pricedZipCodes,
      shopperRankedChainIds: membership.shopperRankedChainIds,
      stores: planStores.map((store) => ({
          id: store.id,
          name: store.name,
          chain: store.chain,
          admittingZipCodes: [...store.admittingZipCodes],
        })),
    });
    const { results, syncSummaries, groupReports } = await runWeeklyAdIngestionForStores({
      nearbyStores: runStores,
      zipCode: flyerZipCode,
      persistToDatabase: true,
      flyerCluster,
      purgeSourceName,
      groupPlan,
    });
    allResults.push(...results);
    allSyncSummaries.push(...syncSummaries);
    if (groupReports && groupReports.length > 0) {
      const byChain = new Map<string, typeof groupReports>();
      for (const report of groupReports) {
        const list = byChain.get(report.chain) ?? [];
        list.push(report);
        byChain.set(report.chain, list);
      }
      for (const [chain, reports] of byChain) {
        console.log(
          formatWeeklyAdGroupDetailLine(
            chain,
            reports.map((report) => ({
              groupKey: report.groupKey,
              anchorLabel: report.anchorLabel || "none",
              storeIds: Array.from({ length: report.storeCount }, () => "store"),
              action: report.action,
              reason: report.reason,
            })),
            new Map(reports.map((report) => [report.groupKey, report.rows])),
          ),
        );
      }
      await saveWeeklyAdGroupRuns(groupReports);
      const pricedGroups = groupReports.filter(
        (report) =>
          report.status === "ok" &&
          report.pricedStoreCount > 0 &&
          (report.action === "fetch" || report.action === "copy"),
      );
      await recordPricedGroupNights(
        pricedGroups.map((report) => ({
          chain: report.chain,
          groupKey: report.hashGroupKey,
        })),
      ).catch((error) => {
        console.warn(
          error instanceof Error
            ? `Ad-group graduation was not saved: ${error.message}`
            : "Ad-group graduation was not saved.",
        );
      });
    }
  }

  for (const result of allResults) {
    console.log(`\n[nightly] [${result.chain}] ${result.status} — ${result.message}`);
    if (result.status === "error" && result.failureDetail) {
      console.log(`[${result.chain}] detail — ${result.failureDetail}`);
    }
    console.log(`  offers: ${result.offers.length}, configured: ${result.configured}`);
  }

  if (retryChain) {
    const retryResult = allResults.find((result) => result.chain === retryChain);
    if (
      retryResult?.thinPage === true &&
      typeof retryResult.rawCardCount === "number" &&
      typeof retryResult.scrapeOfferCount === "number"
    ) {
      const today = weeklyAdRetryDate(new Date());
      writeWeeklyAdRetryState(
        noteWeeklyAdThinResult(
          readWeeklyAdRetryState(today),
          retryChain,
          weeklyAdThinSignature({
            seenCards: retryResult.rawCardCount,
            parsedOffers: retryResult.scrapeOfferCount,
          }),
        ),
      );
    }
  }

  for (const summary of allSyncSummaries) {
    console.log(
      `\n[nightly] [sync:${summary.chain}] synced=${summary.syncedCount}, skipped=${summary.skippedCount}, failed=${summary.failedCount}`,
    );
    console.log(`  ${summary.message}`);
  }

  const chainErrors = allResults.filter((result) => result.status === "error");
  const unrankedChainErrors = chainErrors.filter(
    (result) =>
      !weeklyAdOutcomeFailsNight({
        chain: result.chain,
        failLoud: result.failLoud,
        membership,
      }),
  );
  const unrankedPersistFailures = allSyncSummaries.filter(
    (summary) =>
      summary.failedCount > 0 &&
      !weeklyAdOutcomeFailsNight({
        chain: summary.chain,
        failLoud: summary.failLoud,
        membership,
      }),
  );
  const rankedPersistFailures = allSyncSummaries
    .filter((summary) =>
      weeklyAdOutcomeFailsNight({
        chain: summary.chain,
        failLoud: summary.failLoud,
        membership,
      }),
    )
    .reduce((total, summary) => total + summary.failedCount, 0);

  if (unrankedChainErrors.length > 0 || unrankedPersistFailures.length > 0) {
    const unrankedChains = [
      ...unrankedChainErrors.map((result) => result.chain),
      ...unrankedPersistFailures.map((summary) => summary.chain),
    ]
      .filter((chain): chain is string => Boolean(chain))
      .filter((chain, index, list) => list.indexOf(chain) === index);
    console.warn(
      `\nWeekly-ad chain issue(s) did not fail this run: ${unrankedChains.join(", ")}. A shopper-ranked chain that has not graduated stays a report line. Graduated ranked banners still fail the job.`,
    );
  }

  await recordPricedNights(
    chainsPricedTonight({
      results: allResults,
      syncSummaries: allSyncSummaries,
    }),
  );

  if (shouldFailWeeklyAdIngestExit({
    results: allResults,
    syncSummaries: allSyncSummaries,
    membership,
  })) {
    if (rankedPersistFailures > 0) {
      console.error(
        `\nWeekly-ad ingest finished with ${rankedPersistFailures} ranked persist failure(s). See structured error logs above.`,
      );
    } else if (
      chainErrors.some((result) =>
        weeklyAdOutcomeFailsNight({
          chain: result.chain,
          failLoud: result.failLoud,
          membership,
        }),
      )
    ) {
      console.error(
        `\nWeekly-ad ingest finished with ranked chain failure(s). See structured error logs above.`,
      );
    }
    process.exit(1);
  }

  if (!singleChain && process.env.THEMEALDB_IMPORT_AFTER_WEEKLY_AD === "1") {
    const { runSaleDrivenThemealdbImport, summarizeThemealdbImportReport } =
      await import("@/lib/recipe-import/sale-driven-themealdb-import");
    console.log("\nRunning opt-in sale-driven TheMealDB import...");
    const themealdbReport = await runSaleDrivenThemealdbImport();
    console.log(summarizeThemealdbImportReport(themealdbReport));
  }

  if (allResults.length === 0) {
    console.log(
      "\nNo weekly-ad stores matched the configured ingest ZIP(s). Check YUM4LESS_INGEST_ZIPS and catalog rows near those markets.",
    );
  } else if (allResults.every((result) => result.offers.length === 0)) {
    console.log(
      "\nNo offers parsed. For a deterministic local run, use: npm run ingest:weekly-ads:fixture",
    );
  }
  } finally {
    await ingestLock.release();
  }
}

async function chooseStaleWeeklyAdChain(
  stores: readonly { chain: string }[],
): Promise<{ choice: WeeklyAdChain | null; skipMessage: string }> {
  const chainIds = [...new Set(stores.map((store) => store.chain))].filter(isWeeklyAdChain);
  if (chainIds.length === 0) {
    return {
      choice: null,
      skipMessage: weeklyAdRetrySkipMessage({
        candidates: [],
        attemptsToday: {},
        maxPerDay: readWeeklyAdRetryMaxPerDay(process.env),
      }),
    };
  }
  const pool = getDbPool();
  const orderResult = await pool.query<{ chain_id: string; sort_order: number }>(
    `
      select chain_id, sort_order
      from chain_registry
      where chain_id = any($1::text[])
      order by sort_order asc, chain_id asc
    `,
    [chainIds],
  );
  const ordered: string[] = [];
  const sortOrder = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of orderResult.rows) {
    if (!seen.has(row.chain_id)) {
      seen.add(row.chain_id);
      ordered.push(row.chain_id);
      sortOrder.set(row.chain_id, row.sort_order);
    }
  }
  for (const chainId of chainIds) {
    if (!seen.has(chainId)) {
      ordered.push(chainId);
    }
  }
  const freshness = await queryRankedPriceFreshness(pool);
  const thinPages = await readWeeklyAdThinPageChains();
  const fresh = new Map<string, number>();
  for (const row of freshness.bySource) {
    const parsed = priceSourceFreshnessKind(row.sourceName);
    if (!parsed) {
      continue;
    }
    fresh.set(parsed.chainId, (fresh.get(parsed.chainId) ?? 0) + row.freshCount);
  }
  const today = weeklyAdRetryDate(new Date());
  const state = readWeeklyAdRetryState(today);
  const candidates = ordered.map((chainId) => ({
    chainId,
    freshCount: fresh.get(chainId) ?? 0,
    thinPage: thinPages.has(chainId),
    sortOrder: sortOrder.get(chainId),
  }));
  const maxPerDay = readWeeklyAdRetryMaxPerDay(process.env);
  const choice = selectWeeklyAdRetryChain({
    candidates,
    attemptsToday: state.counts,
    maxPerDay,
    thinStamps: state.thinStamps,
  });
  if (!choice || !isWeeklyAdChain(choice)) {
    return {
      choice: null,
      skipMessage: weeklyAdRetrySkipMessage({
        candidates,
        attemptsToday: state.counts,
        maxPerDay,
        thinStamps: state.thinStamps,
      }),
    };
  }
  writeWeeklyAdRetryState(bumpWeeklyAdRetryCount(state, choice));
  return { choice, skipMessage: "" };
}

function weeklyAdRetryStatePath(): string {
  if (process.env.YUM4LESS_WEEKLY_AD_RETRY_STATE_PATH?.trim()) {
    return process.env.YUM4LESS_WEEKLY_AD_RETRY_STATE_PATH.trim();
  }
  const onTheBox = "/var/log/yum4less/weekly-ad-retry-state.json";
  try {
    mkdirSync(dirname(onTheBox), { recursive: true });
    return onTheBox;
  } catch {
    return join(tmpdir(), "yum4less-weekly-ad-retry-state.json");
  }
}

function readWeeklyAdRetryState(today: string): WeeklyAdRetryState {
  try {
    return parseWeeklyAdRetryState(readFileSync(weeklyAdRetryStatePath(), "utf8"), today);
  } catch {
    return parseWeeklyAdRetryState("", today);
  }
}

function writeWeeklyAdRetryState(state: WeeklyAdRetryState): void {
  const path = weeklyAdRetryStatePath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state)}\n`, "utf8");
}

async function flyerClusterForFetchedZip(input: {
  activeZipCodes: readonly string[];
  admittedById: ReadonlyMap<string, { admittingZipCodes: ReadonlySet<string> }>;
  touchJobTable: boolean;
}): Promise<WeeklyAdIngestFlyerCluster> {
  const cached = await loadCachedTouchingZips(input.activeZipCodes);
  if (!cached.ok) {
    const message = weeklyAdTouchingZipFailureMessage(cached.error);
    if (input.touchJobTable) {
      await failIngestJobByKind({ kind: "weekly-ad", error: message }).catch((error) => {
        console.error(error instanceof Error ? error.message : error);
      });
    }
    throw new Error(message);
  }

  const admittingZipCodesByStoreId = new Map<string, readonly string[]>();
  for (const [storeId, store] of input.admittedById) {
    admittingZipCodesByStoreId.set(storeId, [...store.admittingZipCodes]);
  }

  return {
    activeZipCodes: input.activeZipCodes,
    touchingByActiveZip: cached.touchingByZip,
    admittingZipCodesByStoreId,
  };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
