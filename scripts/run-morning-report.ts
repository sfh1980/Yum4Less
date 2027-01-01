import { readBusinessTimeZone } from "@/lib/business-time-zone";
import { listIngestMarkets } from "@/lib/active-markets";
import { resetDbPoolForTests } from "@/lib/db";
import { loadEnvLocal } from "@/lib/load-env-local";
import { loadLatestIngestJobs, runAfterUpdateChecks } from "@/lib/owner/after-update-repository";
import { activateOwnerIngestMarket } from "@/lib/owner/ingest-markets";
import { listDiscoveredChainsWithoutSaleSource } from "@/lib/chain-registry-ensure";
import { listSurroundingZipCodes } from "@/lib/owner/surrounding-zips";
import { fetchCloudflareMorning } from "@/lib/owner/cloudflare-morning-client";
import { postMorningDiscord } from "@/lib/owner/morning-discord";
import {
  logMorningChainPriceFailure,
  loadMorningChainPriceFacts,
  loadUnchangedWeeklyAdSummary,
} from "@/lib/owner/morning-chain-prices";
import { formatBusinessCalendarDate } from "@/lib/business-time-zone";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";
import {
  isMissingSameAdSchema,
  loadLatestSameAdReport,
} from "@/lib/same-ad/same-ad-repository";
import {
  appendMorningIssue,
  chainPriceExceptionsInNote,
  COVERAGE_BASELINE_MORNINGS,
  previousMarkedShopperCensus,
  readMorningDropAlertShare,
  shopperWindowBaselineHigh,
  withShopperWindowBaseline,
  thinPageNamesInNote,
  coverageDropNamesInNote,
  composeMorningReport,
  readMorningCoverageDropRatio,
  rowsPerStoreInNote,
  isDiscordWebhookUrl,
  isMorningZipAddDay,
  morningZipAddsEnabled,
  morningReportDate,
  morningWeekday,
  datedOutsideCheckLine,
  parseExternalCheckDetail,
  isBeforeOutsideCheckCutoff,
  outsideCheckWhenLabel,
  outsideChecksAreReported,
  pickMorningZipCandidates,
  type MorningZipAddSkip,
  countConsecutiveRecipeImportMisses,
  previousMorningReportDate,
  RECIPE_IMPORT_DID_NOT_FINISH,
  recipeImportDidNotFinish,
  type MorningChainPriceFact,
  type ZipProbeOutcome,
} from "@/lib/owner/morning-report";
import {
  isMissingMorningReportSchema,
  listAddedZipCodes,
  listZipsWaitingForTest,
  readExternalCheck,
  readLatestExternalCheckBefore,
  readMorningReport,
  readRecentCoverageBaselines,
  recordZipAdd,
  recordZipTest,
  saveMorningReport,
} from "@/lib/owner/morning-report-repository";
import { probeShopperArea } from "@/lib/owner/morning-shopper-probe";
import {
  applyRunStatsToChainFacts,
  matchedCountsFromRunStats,
  readNoFlyerNights,
  readWeeklyAdRunStats,
} from "@/lib/weekly-ad-ingestion/weekly-ad-run-stats";
import { readNoFlyerGraceNights } from "@/lib/weekly-ad-ingestion/weekly-ad-run-reasons";
import { isOsmOverpassDisabled } from "@/lib/osm-food-retail-discovery";
import { readRecipeImportNeedsYouMornings } from "@/lib/recipe-import/themealdb-settings";

loadEnvLocal();
process.env.YUM4LESS_DB_POOL = "ingest";

const APP_ORIGIN =
  process.env.YUM4LESS_MORNING_APP_ORIGIN?.trim() || "http://yum4less-app:3000";

export async function runMorningReport(): Promise<void> {
  readBusinessTimeZone();
  if (process.env.YUM4LESS_MORNING_REPORT !== "1") {
    console.log(
      "Morning report skipped. The ingest cron sets YUM4LESS_MORNING_REPORT=1. A laptop run does not turn ZIPs on.",
    );
    return;
  }

  const reportDate = morningReportDate();
  const weekday = morningWeekday();
  const discordConfigured = isDiscordWebhookUrl(
    process.env.YUM4LESS_MORNING_DISCORD_WEBHOOK_URL,
  );
  const external = await readExternalCheck(reportDate).catch((error) => {
    if (isMissingMorningReportSchema(error)) {
      throw error;
    }
    return null;
  });
  const checks = await runAfterUpdateChecks(["last-night", "freshness"]);
  const nightJobs = await loadLatestIngestJobs();
  const lastNightOk = checks.find((check) => check.id === "last-night")?.ok === true;
  const pricesFresh = checks.find((check) => check.id === "freshness")?.ok === true;
  const markets = await listIngestMarkets();
  const active = markets.filter((market) => market.status === "active");
  const activeZipCodes = new Set(active.map((market) => market.zipCode));
  const alreadyAdded = await listAddedZipCodes();

  const zipResults: { zipCode: string; outcome: ZipProbeOutcome }[] = [];
  const waiting = await listZipsWaitingForTest(reportDate);
  for (const row of waiting) {
    if (!lastNightOk) {
      zipResults.push({ zipCode: row.zipCode, outcome: "waiting" });
      continue;
    }
    const market = active.find((item) => item.zipCode === row.zipCode);
    if (
      market?.latitude === null ||
      market?.latitude === undefined ||
      market.longitude === null ||
      market.longitude === undefined
    ) {
      zipResults.push({ zipCode: row.zipCode, outcome: "failed" });
      await recordZipTest({
        zipCode: row.zipCode,
        testedOn: reportDate,
        outcome: "failed",
      });
      continue;
    }
    const probe = await probeShopperArea({
      origin: APP_ORIGIN,
      latitude: market.latitude,
      longitude: market.longitude,
    });
    zipResults.push({ zipCode: row.zipCode, outcome: probe.outcome });
    await recordZipTest({
      zipCode: row.zipCode,
      testedOn: reportDate,
      outcome: probe.outcome,
    });
  }

  const addDay = isMorningZipAddDay(reportDate);
  const addedZipCodes: string[] = [];
  const addErrors: string[] = [];
  let addSkipped: MorningZipAddSkip = null;
  let nearbyLeft = false;

  if (!morningZipAddsEnabled()) {
    addSkipped = "paused";
  } else if (!addDay) {
    addSkipped = "not-add-day";
  } else if (!lastNightOk) {
    addSkipped = "last-night";
  } else {
    const blockedZipCodes = new Set(
      markets
        .filter((market) => market.status === "active" || market.status === "paused")
        .map((market) => market.zipCode),
    );
    for (const zipCode of alreadyAdded) {
      blockedZipCodes.add(zipCode);
    }
    const surrounding = await listSurroundingZipCodes({
      activeZipCodes: active.map((market) => market.zipCode),
      blockedZipCodes,
    });
    if (!surrounding.ok) {
      addErrors.push("Surrounding areas could not be listed.");
    } else {
    const offZips = surrounding.zipCodes;
    const candidates = pickMorningZipCandidates({
      zipCodes: offZips,
      activeZipCodes,
      alreadyAdded,
    });
    nearbyLeft =
      offZips.filter(
        (zipCode) =>
          !activeZipCodes.has(zipCode) && !alreadyAdded.has(zipCode),
      ).length > candidates.length;
    if (candidates.length === 0) {
      addSkipped = "none-left";
      nearbyLeft = false;
    }
    for (const zipCode of candidates) {
      const activated = await activateOwnerIngestMarket(zipCode, {
        notes: "Activated by the morning job",
      });
      if (!activated.ok) {
        addErrors.push(`Could not add ${zipCode}. ${activated.error}`);
        continue;
      }
      addedZipCodes.push(zipCode);
      await recordZipAdd({ zipCode, addedOn: reportDate });
    }
    if (candidates.length > 0 && addedZipCodes.length === 0) {
      addSkipped = null;
    }
    }
  }

  const chainsWithoutSaleSource = await listDiscoveredChainsWithoutSaleSource().catch(
    () => [],
  );
  let chainPrices: MorningChainPriceFact[] | undefined;
  let chainPriceLoadFailedNames: string[] | undefined;
  let priorChainPriceExceptions: string[] | null | undefined;
  let previousRowsPerStore: Record<string, number> | null | undefined;
  let previousMorningRowsPerStore: Record<string, number> | null | undefined;
  let matchedToday: Record<string, number> | null | undefined;
  let matchedPrevious: Record<string, number> | null | undefined;
  let noFlyerNights: Record<string, number> | null | undefined;
  let priorCoverageDropNames: string[] | null | undefined;
  let priorThinPageNames: string[] | null | undefined;
  try {
    chainPrices = await loadMorningChainPriceFacts({
      activeZipCodes: active.map((market) => market.zipCode),
    });
    const yesterday = previousMorningReportDate(reportDate);
    const priorNote = yesterday ? await readMorningReport(yesterday) : null;
    priorChainPriceExceptions = priorNote
      ? chainPriceExceptionsInNote(priorNote.body)
      : null;
    const baselines = await readRecentCoverageBaselines(
      reportDate,
      COVERAGE_BASELINE_MORNINGS,
    );
    previousRowsPerStore = shopperWindowBaselineHigh(baselines);
    previousMorningRowsPerStore = previousMarkedShopperCensus(baselines);
    const todayStats = await readWeeklyAdRunStats(reportDate);
    const yesterdayStats = yesterday ? await readWeeklyAdRunStats(yesterday) : null;
    chainPrices = applyRunStatsToChainFacts(chainPrices, todayStats);
    matchedToday = matchedCountsFromRunStats(todayStats);
    matchedPrevious = matchedCountsFromRunStats(yesterdayStats);
    noFlyerNights = await readNoFlyerNights(reportDate);
    priorCoverageDropNames = priorNote
      ? coverageDropNamesInNote(priorNote.body)
      : null;
    priorThinPageNames = priorNote ? thinPageNamesInNote(priorNote.body) : null;
  } catch (error) {
    logMorningChainPriceFailure(error);
    chainPriceLoadFailedNames = await listChainDisplayNamesForMorningLoadFailure();
    chainPrices = undefined;
    priorChainPriceExceptions = undefined;
    previousRowsPerStore = undefined;
    previousMorningRowsPerStore = undefined;
    matchedToday = undefined;
    matchedPrevious = undefined;
    noFlyerNights = undefined;
    priorCoverageDropNames = undefined;
    priorThinPageNames = undefined;
  }
  const unchangedAds = await loadUnchangedWeeklyAdSummary();
  const unchangedAdLine =
    unchangedAds && unchangedAds.since
      ? `${unchangedAds.chainCount} chains' ads unchanged since ${formatBusinessCalendarDate(unchangedAds.since, readBusinessTimeZone())}`
      : undefined;
  const cloudflare = await fetchCloudflareMorning();
  const recipeImportFailed = recipeImportDidNotFinish(nightJobs);
  const recipeImportNeedsYouAfter = readRecipeImportNeedsYouMornings();
  const recipeImportPriorMisses = recipeImportFailed
    ? await priorRecipeImportMisses(reportDate, recipeImportNeedsYouAfter).catch(() => 0)
    : 0;
  const todayCodeTests = external?.codeTests ?? "not_reported";
  const todaySiteCheck = external?.siteCheck ?? "not_reported";
  const todayDetail = parseExternalCheckDetail(external?.detail);
  const outsideMissing =
    todayCodeTests === "not_reported" || todaySiteCheck === "not_reported";
  const outsideCheckPending = outsideMissing && isBeforeOutsideCheckCutoff(new Date());
  let codeTestsLine: string | undefined;
  let siteCheckLine: string | undefined;
  if (outsideCheckPending) {
    const prior = await readLatestExternalCheckBefore(reportDate).catch((error) => {
      if (isMissingMorningReportSchema(error)) {
        throw error;
      }
      return null;
    });
    if (prior) {
      const when = outsideCheckWhenLabel(reportDate, prior.checkDate);
      if (todayCodeTests === "not_reported") {
        const priorDetail = parseExternalCheckDetail(prior.detail);
        const failedLine =
          prior.codeTests === "passed"
            ? "Code tests passed."
            : priorDetail.codeTestsDetail
              ? `Code tests failed: ${priorDetail.codeTestsDetail.replace(/\.+$/, "")}.`
              : "Code tests failed.";
        codeTestsLine = datedOutsideCheckLine(failedLine, when);
      }
      if (todaySiteCheck === "not_reported") {
        siteCheckLine = datedOutsideCheckLine(
          prior.siteCheck === "passed"
            ? "The site answered from outside."
            : "The site did not answer from outside.",
          when,
        );
      }
    }
  }
  let adGroupLines: string[] = [];
  try {
    const { loadLatestWeeklyAdGroupReports } = await import(
      "@/lib/weekly-ad-ingestion/weekly-ad-group-repository"
    );
    const { morningAdGroupSentences } = await import(
      "@/lib/weekly-ad-ingestion/weekly-ad-group-plan"
    );
    const reports = await loadLatestWeeklyAdGroupReports();
    const byChain = new Map<string, (typeof reports)>();
    for (const report of reports) {
      const list = byChain.get(report.chain) ?? [];
      list.push(report);
      byChain.set(report.chain, list);
    }
    adGroupLines = morningAdGroupSentences(
      [...byChain.entries()].map(([chain, groups]) => ({
        displayName:
          chainPrices?.find((fact) => fact.chainId === chain)?.displayName ?? chain,
        groups: groups.map((group) => ({
          groupKey: group.groupKey,
          action: group.action,
          reason: group.reason,
          storeCount: group.storeCount,
          pricedStoreCount: group.pricedStoreCount,
          outsideState: group.outsideState,
          kind: group.kind,
        })),
      })),
    );
  } catch (error) {
    if (!(error instanceof Error) || !/weekly_ad_group_runs/i.test(error.message)) {
      throw error;
    }
  }
  let scopeInvariantLines: string[] = [];
  let scopeInvariantNeedsYou = false;
  try {
    const { loadMorningScopeInvariantFacts, morningScopeInvariantLines } =
      await import("@/lib/owner/morning-scope-invariants");
    const facts = await loadMorningScopeInvariantFacts();
    const invariants = morningScopeInvariantLines(facts);
    scopeInvariantLines = invariants.lines;
    scopeInvariantNeedsYou = invariants.needsAttention;
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Scope invariant check failed.",
    );
    scopeInvariantLines = [
      "Stores outside active ZIPs with prices fetched in the last day: check failed.",
    ];
    scopeInvariantNeedsYou = true;
  }
  let sameAdLines: string[] = [];
  try {
    const saved = await loadLatestSameAdReport();
    if (saved?.summary) {
      sameAdLines.push(saved.summary);
    }
    if (saved) {
      sameAdLines.push(...saved.parkedFlyerLines);
    }
  } catch (error) {
    if (!isMissingSameAdSchema(error)) {
      throw error;
    }
  }
  let note = composeMorningReport({
    weekday,
    codeTests: todayCodeTests,
    siteCheck: todaySiteCheck,
    outsideCheckPending,
    ...(codeTestsLine ? { codeTestsLine } : {}),
    ...(siteCheckLine ? { siteCheckLine } : {}),
    ...(todayDetail.codeTestsDetail
      ? { codeTestsDetail: todayDetail.codeTestsDetail }
      : {}),
    ...(todayDetail.overrideLine ? { overrideLine: todayDetail.overrideLine } : {}),
    lastNightOk,
    pricesFresh,
    addDay,
    addedZipCodes,
    addSkipped,
    addErrors,
    zipResults,
    nearbyLeft,
    discordConfigured,
    chainsWithoutSaleSource,
    ...(chainPriceLoadFailedNames
      ? { chainPriceLoadFailedNames }
      : {}),
    ...(unchangedAdLine ? { unchangedAdLine } : {}),
    ...(chainPrices
      ? {
          chainPrices,
          priorChainPriceExceptions,
          previousRowsPerStore,
          previousMorningRowsPerStore,
          matchedToday,
          matchedPrevious,
          ...(noFlyerNights ? { noFlyerNights } : {}),
          noFlyerGraceNights: readNoFlyerGraceNights(),
          priorCoverageDropNames,
          priorThinPageNames,
          coverageDropRatio: readMorningCoverageDropRatio(),
          dropAlertShare: readMorningDropAlertShare(),
        }
      : {}),
    groceryFileIsStoreSource: isOsmOverpassDisabled(),
    recipeImportFailed,
    recipeImportPriorMisses,
    recipeImportNeedsYouAfter,
    ...(cloudflare ? { cloudflare } : {}),
    ...(sameAdLines.length > 0 ? { sameAdLines } : {}),
    ...(adGroupLines.length > 0 ? { adGroupLines } : {}),
    ...(scopeInvariantLines.length > 0
      ? { scopeInvariantLines, scopeInvariantNeedsYou }
      : {}),
  });

  const checksReported = outsideChecksAreReported(todayCodeTests, todaySiteCheck);
  if (discordConfigured && checksReported) {
    const posted = await postMorningDiscord(note.body).catch(() => ({ ok: false }));
    if (!posted.ok) {
      note = appendMorningIssue(note, "Discord did not accept the note.");
    }
  }

  await saveMorningReport({
    reportDate,
    kind: "morning",
    body: note.body,
    needsAttention: note.needsAttention,
    coverageBaseline: chainPrices
      ? withShopperWindowBaseline(rowsPerStoreInNote(note.body))
      : null,
  });
  console.log(note.body);
}

/** Newest-first prior notes. A missing note or a note without the line ends the streak. */
async function priorRecipeImportMisses(reportDate: string, limit: number): Promise<number> {
  const bodies: string[] = [];
  let cursor = previousMorningReportDate(reportDate);
  for (let index = 0; index < limit && cursor; index += 1) {
    const note = await readMorningReport(cursor);
    if (!note) {
      break;
    }
    bodies.push(note.body);
    if (!note.body.includes(RECIPE_IMPORT_DID_NOT_FINISH)) {
      break;
    }
    cursor = previousMorningReportDate(cursor);
  }
  return countConsecutiveRecipeImportMisses(bodies);
}

async function listChainDisplayNamesForMorningLoadFailure(): Promise<string[]> {
  try {
    const registry = await listChainRegistry();
    const names = registry
      .filter((row) => row.shopperRanked)
      .map((row) => row.displayName.trim())
      .filter((name) => name.length > 0);
    return names.length > 0 ? names : ["Chain prices"];
  } catch {
    return ["Chain prices"];
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL =
      "postgresql://postgres:postgres@localhost:5433/yum4less_dev";
  }
  try {
    await runMorningReport();
  } finally {
    await resetDbPoolForTests();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Morning report crashed: ${message}`);
  process.exit(1);
});
