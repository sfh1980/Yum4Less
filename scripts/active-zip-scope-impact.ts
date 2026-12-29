/**
 * Read-only pre-deploy report for the active-ZIP store rule.
 * Run on the NAS before db:migrate. Writes nothing. No live outline fetch.
 *
 *   npx tsx scripts/active-zip-scope-impact.ts
 */
import { loadEnvLocal } from "@/lib/load-env-local";
import {
  formatActiveZipScopeImpactReport,
  loadActiveZipScopeImpactReport,
} from "@/lib/active-zip-scope-impact";

loadEnvLocal();

async function main(): Promise<void> {
  const report = await loadActiveZipScopeImpactReport();
  console.log(formatActiveZipScopeImpactReport(report));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
