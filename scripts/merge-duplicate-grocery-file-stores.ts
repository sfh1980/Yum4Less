import { loadEnvLocal } from "@/lib/load-env-local";
import {
  applyGroceryFileCleanup,
  formatGroceryFileCleanupLine,
  listGroceryFileCleanupPairs,
  listStaleOsmCatalogStores,
} from "@/lib/merge-duplicate-grocery-file-stores";

loadEnvLocal();

const apply = process.argv.includes("--apply");
const includeStale = process.argv.includes("--include-stale");

async function main(): Promise<void> {
  const pairs = await listGroceryFileCleanupPairs();
  console.log(
    apply
      ? `Applying ${pairs.length} grocery-file duplicate pair(s).`
      : `Dry run. ${pairs.length} grocery-file duplicate pair(s). Pass --apply to write.`,
  );
  for (const pair of pairs) {
    console.log(formatGroceryFileCleanupLine(pair));
  }
  if (pairs.length === 0) {
    console.log("No grocery-file duplicate pairs.");
  }

  const stale = await listStaleOsmCatalogStores();
  console.log(
    `Stale osm catalog rows hidden from the night and the map: ${stale.length}. They are not deleted.`,
  );
  if (includeStale) {
    for (const row of stale) {
      const tag = row.shopTag ? ` shop ${row.shopTag}` : " no open grocery-file row";
      console.log(`stale ${row.id} (${row.name})${tag}`);
    }
  } else if (stale.length > 0) {
    console.log("Pass --include-stale to list those rows.");
  }

  if (apply && pairs.length > 0) {
    await applyGroceryFileCleanup(pairs);
    console.log(`Deleted ${pairs.length} duplicate store row(s).`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  process.exitCode = 1;
});
