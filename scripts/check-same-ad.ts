/**
 * Compare ad identity across active ZIPs and a sample of stores.
 *
 * Default saves the result. --dry-run prints and does not write.
 * --fixture makes no network call and does not write.
 * Without --force, a night that is not the changeover weekday exits 0.
 * The weekly-ad copy is not changed. This script does not write price rows.
 *
 * NAS, after migration 050 is applied:
 *   sudo docker exec -w /app yum4less-ingest npx tsx scripts/check-same-ad.ts --force
 * Save the printed lines into the vault note for that run.
 */
import { readBusinessTimeZone } from "@/lib/business-time-zone";
import { loadEnvLocal } from "@/lib/load-env-local";
process.env.YUM4LESS_DB_POOL = "ingest";
import {
  currentAdWeek,
  isChangeoverNight,
  readChangeoverWeekday,
} from "@/lib/same-ad/same-ad-group";
import { loadSameAdPlan } from "@/lib/same-ad/same-ad-plan";
import { saveSameAdRun } from "@/lib/same-ad/same-ad-repository";
import { formatSameAdRunLog, runSameAdCheck } from "@/lib/same-ad/same-ad-run";
import { resolvePublixStoreForZip } from "@/lib/weekly-ad-ingestion/publix-weekly-ad-store";

loadEnvLocal();

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const fixture = args.has("--fixture") || process.env.YUM4LESS_WEEKLY_AD_FIXTURE === "1";
const force = args.has("--force");

function gapMs(): number {
  const parsed = Number(process.env.YUM4LESS_SAME_AD_GAP_MS ?? "1500");
  if (!Number.isFinite(parsed)) {
    return 1500;
  }
  return Math.min(2000, Math.max(1000, parsed));
}

async function main() {
  if (fixture) {
    console.log("Fixture same-ad check. No requests. Nothing saved.");
    return;
  }

  const timeZone = readBusinessTimeZone();
  const changeover = readChangeoverWeekday();
  const now = new Date();
  if (!force && !isChangeoverNight(now, timeZone, changeover)) {
    console.log(
      `Not ${changeover}. Same-ad check waits for changeover night. Pass --force to run now.`,
    );
    return;
  }

  const adWeek = currentAdWeek(now, timeZone, changeover);
  const plan = await loadSameAdPlan({ adWeek });
  if (!plan.anchorZip) {
    console.log("No active ZIP. Nothing to compare.");
    return;
  }

  console.log(
    `Same-ad settings: sample_per_run=${plan.samplePerRun}, page_retry_limit=${plan.pageRetryLimit}, page_retry_budget_ms=${plan.pageRetryBudgetMs}, rotation_started_on=${plan.rotationStartedOn ?? "unset"}`,
  );
  const nightlyPublixStoreNumber = await nightlyPublixStoreNumberFor(plan.anchorZip, plan.chains);
  const { createLiveSameAdFetchers } = await import("../src/lib/same-ad/same-ad-live");
  const result = await runSameAdCheck({
    adWeek,
    anchorZip: plan.anchorZip,
    zipCodes: plan.zipCodes,
    chains: plan.chains,
    stores: plan.stores,
    touchingByZip: plan.touchingByZip,
    fetchers: createLiveSameAdFetchers(),
    samplePerRun: plan.samplePerRun,
    gapMs: gapMs(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    overlapSamePercent: plan.overlapSamePercent,
    zipState: plan.zipState,
    priorCheckedStoreIds: plan.priorCheckedStoreIds,
    history: plan.history,
    nightlyPublixStoreNumber,
    pageRetryBudgetMs: plan.pageRetryBudgetMs,
    rotationStartedOn: plan.rotationStartedOn,
  });

  for (const line of formatSameAdRunLog(result)) {
    console.log(line);
  }
  if (dryRun) {
    console.log("Dry run. Nothing saved.");
    return;
  }
  await saveSameAdRun(result);
  console.log(`Saved same-ad check for ad week ${result.adWeek}.`);
}

async function nightlyPublixStoreNumberFor(
  anchorZip: string,
  chains: readonly { mode: string; weeklyAdAdapter: string | null }[],
): Promise<string | null> {
  const publix = chains.some(
    (chain) => chain.mode === "store_page" && chain.weeklyAdAdapter === "publix-weekly-ad",
  );
  if (!publix) {
    return null;
  }
  const resolved = await resolvePublixStoreForZip(anchorZip);
  const storeNumber = resolved.storeCookie?.StoreNumber;
  return typeof storeNumber === "number" && Number.isFinite(storeNumber)
    ? String(storeNumber)
    : null;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
