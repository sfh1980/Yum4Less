/**
 * Hide or delete stores outside active ZIPs.
 *
 * Default is a dry run. --apply writes exactly what the dry run printed,
 * in one transaction. Prices are never moved or duplicated.
 *
 *   npx tsx scripts/out-of-scope-stores.ts
 *   npx tsx scripts/out-of-scope-stores.ts --apply
 */
import { loadEnvLocal } from "@/lib/load-env-local";
import {
  applyOutOfScopeStorePlan,
  formatOutOfScopeStoreLine,
  planOutOfScopeStores,
} from "@/lib/out-of-scope-stores";

loadEnvLocal();

const apply = process.argv.includes("--apply");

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
  if (plans.length === 0) {
    console.log("No stores outside active ZIPs.");
  }
  if (apply && plans.length > 0) {
    await applyOutOfScopeStorePlan(plans);
    const hidden = plans.filter((plan) => plan.decision === "HIDE").length;
    const deleted = plans.filter((plan) => plan.decision === "DELETE").length;
    console.log(`Hid ${hidden} store(s). Deleted ${deleted} store(s).`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
