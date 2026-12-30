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
  formatOutOfScopeStoreLine,
  formatOutOfScopeSummary,
  planOutOfScopeStores,
} from "@/lib/out-of-scope-stores";

loadEnvLocal();

const apply = process.argv.includes("--apply");
const skipBlocked = process.argv.includes("--skip-blocked");

async function main(): Promise<void> {
  const plans = await planOutOfScopeStores();
  console.log(
    apply
      ? `Applying ${plans.length} out-of-scope store decision(s).`
      : `Dry run. ${plans.length} out-of-scope store decision(s). Pass --apply to write.`,
  );
  for (const plan of plans) {
    console.log(formatOutOfScopeStoreLine(plan));
  }
  console.log(formatOutOfScopeSummary(plans));
  if (plans.length === 0) {
    console.log("No stores outside active ZIPs.");
  }
  if (!apply) {
    return;
  }
  if (plans.length === 0) {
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
