/**
 * Hide or delete stores outside active ZIPs.
 *
 * Default is a dry run. --apply writes exactly what the dry run printed,
 * in one transaction. Prices are never moved or duplicated.
 * If any store is BLOCKED, --apply writes nothing unless --skip-blocked.
 *
 *   npx tsx scripts/out-of-scope-stores.ts
 *   npx tsx scripts/out-of-scope-stores.ts --apply
 *   npx tsx scripts/out-of-scope-stores.ts --apply --skip-blocked
 */
import { loadEnvLocal } from "@/lib/load-env-local";
import {
  applyOutOfScopeStorePlan,
  formatGuardKeptStoreLine,
  formatOutOfScopeStoreLine,
  formatOutOfScopeSummary,
  planOutOfScopeCleanup,
} from "@/lib/out-of-scope-stores";

loadEnvLocal();

const apply = process.argv.includes("--apply");
const skipBlocked = process.argv.includes("--skip-blocked");

async function main(): Promise<void> {
  const cleanup = await planOutOfScopeCleanup();
  const plans = cleanup.plans;
  console.log(
    apply
      ? `Applying ${plans.length} out-of-scope store decision(s).`
      : `Dry run. ${plans.length} out-of-scope store decision(s). Pass --apply to write.`,
  );
  for (const plan of plans) {
    console.log(formatOutOfScopeStoreLine(plan));
  }
  for (const store of cleanup.guardKeptStores) {
    console.log(formatGuardKeptStoreLine(store));
  }
  console.log(formatOutOfScopeSummary(plans, cleanup.guardKeptStores.length));
  if (plans.length === 0 && cleanup.guardKeptStores.length === 0) {
    console.log("No stores outside active ZIPs.");
  }
  if (!apply) {
    return;
  }
  if (plans.length === 0) {
    if (cleanup.guardKeptStores.length > 0) {
      console.log(
        `Wrote nothing for ${cleanup.guardKeptStores.length} store(s) kept by the mass-drop guard.`,
      );
    }
    return;
  }
  const result = await applyOutOfScopeStorePlan(plans, { skipBlocked });
  if (!result.applied) {
    console.error(
      `Refusing --apply: ${result.blocked.length} store(s) are BLOCKED. Nothing was written. Pass --skip-blocked to apply the rest.`,
    );
    for (const plan of result.blocked) {
      console.error(formatOutOfScopeStoreLine(plan));
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Hid ${result.hidden} store(s). Deleted ${result.deleted} store(s).`);
  if (cleanup.guardKeptStores.length > 0) {
    console.log(
      `Wrote nothing for ${cleanup.guardKeptStores.length} store(s) kept by the mass-drop guard.`,
    );
  }
  if (result.skipped.length > 0) {
    console.log(`Skipped ${result.skipped.length} BLOCKED store(s):`);
    for (const plan of result.skipped) {
      console.log(formatOutOfScopeStoreLine(plan));
    }
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
