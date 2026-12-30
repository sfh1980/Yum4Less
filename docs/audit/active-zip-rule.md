# Active-ZIP rule audit

Date: 2026-12-30. Branch: `fix/zip4-morning-count-and-invariants`.

Owner rule: only act on stores within the active ZIPs. No radius widening.

## How scope was decided before this change

There was no single "store is in an active ZIP" function.

| Helper | File | What it actually decided |
|---|---|---|
| `listActiveMarketZipCodes` | `src/lib/active-markets.ts` | Which ZIP codes are `status = 'active'` in `active_markets`. Not a store test. |
| `resolveScheduledIngestZipCodes` | `src/lib/ingest-zip-codes.ts` | Which ZIPs a night walks. Env overlay wins; otherwise `active_markets`. |
| `storePassesIngestFence` | `src/lib/market-ingest-fence.ts` | Store coordinates are within `ingest_miles` of the ZIP center **and**, when the Census outline loads, inside that ZCTA. |
| `resolveIngestFenceForZip` | `src/lib/market-ingest-fence.ts` | Loads `active_markets.ingest_miles` (often 26) and the ZCTA. If the outline is missing, the fence falls back to the mile circle only. |

**`ingest_miles` (26):** a safety cap around the ZIP geocode. Nightly ingest and Owner Check used it with the Census outline. It is **not** "the store's postal code is an active ZIP". A store 5–10 miles from an active ZIP can sit inside 26 miles and still have postal code 23112, 23114, or 23231. Those ZIPs are not in `active_markets`. The 26-mile circle is radius widening. After this change, jobs do not use `ingest_miles` to decide store scope. The column still exists for density records and Owner Check display.

Shared rule now: `decideStoreActiveZipScope` in `src/lib/active-zip-scope.ts`. A store is in scope when it has finite coordinates **and** either a `postal_code` of `^\d{5}(-\d{4})?$` whose first 5 digits are an active `active_markets` ZIP, or a blank `postal_code` whose coordinates sit inside a saved outline of an active ZIP. ZIP+4 is not treated as a missing postal code. `"2323"` and `"abcde"` stay out. A failed `active_markets` read is out of scope and logged.

## Jobs and surfaces before the change

| Surface | Rule used | Could it act on a store whose postal code is not an active ZIP? |
|---|---|---|
| Map-catalog | Loop active ingest ZIPs; admit pins by ZCTA ∩ `ingest_miles` (`src/lib/store-catalog-sync.ts` ~1392–1453). Publix locator searched the ZIP and did not apply the fence (`src/lib/publix-catalog-sync.ts` ~231–238). | Yes. Fence can include a neighbor-ZIP building. Locator can save a store whose ZIP is the searched ZIP's neighbor. |
| Grocery-file fill | Same fence (`src/lib/grocery-file-catalog.ts` `admitGroceryFilePlace`). Grocery places have no postal code. | Yes, inside the 26-mile / outline fence. |
| Provider-sync (Kroger API) | Per ingest ZIP, API radius default 8 mi, OSM 12 mi (`scripts/sync-provider-prices.ts`). No ZCTA. Pricing used the whole catalog snapshot. | Yes. |
| Weekly-ad fetch and group planning | Fence per active ZIP; `admittingZipCodes` from that fence (`scripts/ingest-weekly-ads.ts` ~159–193). | Pricing skipped stores that never passed any fence. A fence-admitted store with a non-active postal code could still be priced. |
| Same-ad check | Loaded every chain store with a ZIP or coordinates (`src/lib/same-ad/same-ad-plan.ts`). No active-ZIP store filter. | Yes. Out-of-ZIP Publix rows 1592, 1596, 1694 were in the sample universe and showed up as skipped. |
| Ranked-price freshness | Global `price_observations` (`src/lib/ingest/ingest-freshness-heartbeat.ts`). No store ZIP. | Yes, any ranked row counted. |
| TheMealDB from sales | Global weekly-ad sale ingredients (`src/lib/recipe-import/sale-ingredient-query.ts`). | Yes. |
| Morning note and readiness | Admitted counts used the ingest fence (`src/lib/owner/morning-chain-prices.ts`, `area-readiness-repository.ts`). Fresh totals were global. | Counts could include fence-only stores. Freshness could include out-of-ZIP rows. |
| `/owner` Markets / Check | Fence with `ingest_miles` + ZCTA (`src/lib/owner/ingest-markets.ts`). Check of a ZIP that is not active yet still lists outline pins so the owner can decide. | Check preview can show pins for a ZIP being inspected. Coverage default listed every `store_coverage` row. |
| Shopper store list / map / ranking | Shopper search radius only (`src/lib/market-search-service.ts`). Catalog load dropped hidden OSM rows, not out-of-ZIP rows. | Yes. |

## What was wrong

These jobs decided scope their own way, or used radius / outline instead of active ZIP membership:

1. Map-catalog and grocery-file fill (`ingest_miles` + ZCTA).
2. Publix locator save (no fence).
3. Provider-sync (API / OSM radius, no postal-code gate).
4. Weekly-ad admission (`admittingZipCodes` from the fence, not `stores.postal_code`).
5. Same-ad store load (all catalog chain stores).
6. Ranked-price freshness and TheMealDB (global price rows).
7. Morning admitted counts (fence).
8. Owner Coverage (nationwide unless a ZIP query applied a fence).
9. Shopper map and ranking (search radius only).

The six Kroger stores with 0 rows (Bellgrade, Breckenridge, Gayton Crossing, Midlothian, Swift Creek, Iron Bridge) match the same pattern as Publix 1592 / 1596 / 1694: catalog rows whose postal codes are outside `active_markets`, never priced by the night. Confirm on the live DB with the dry run; this audit did not query the NAS.

## After this change

Every job above that fetches, prices, counts, or shows a store goes through `decideStoreActiveZipScope` / `loadCatalogStores` (shopper catalog) or `loadInScopeStoreIds` (price and freshness counts). Catalog writes go through `upsertCatalogStores`, which refuses an out-of-scope row and accepts a ZIP+4 row whose 5-digit ZIP is active. Grocery-file and OSM fills look up ZIP membership from the ZIP outline, stamp that ZIP as `postal_code`, then apply the shared rule. The shared rule itself falls back to the saved outline when `postal_code` is blank, so a grocery-file row stays in scope on the first night after deploy even before a fill job stamps the ZIP. The stamp never overwrites a non-null `postal_code`. A missing outline for an active ZIP is a morning **Needs you** line (`ZIP 23xxx has no saved outline`), not a silent drop. `ingest_miles` is no longer a store-scope test.

SQL form `STORE_IN_ACTIVE_ZIP_SCOPE_SQL` compares `left(btrim(stores.postal_code), 5)` and accepts ZIP+4. Price-count queries use `loadInScopeStoreIds` so a blank postal code still gets the outline fallback.

If a job would drop more than `active_zip_scope_settings.max_priced_drop_share` (migration `055`, default 20%) of the stores priced in the last 2 days, it keeps those stores, logs the event, and the morning note names the job and the counts.

Owner pre-deploy report, read-only, run on the NAS before `db:migrate`: `npx tsx scripts/active-zip-scope-impact.ts`. Live NAS check on 2026-12-29, stores priced in the last 2 days, expected after this rule:

| Source | Priced | Kept | Dropped |
|---|---|---|---|
| publix-store-locator | 11 | 11 | 0 |
| osm-extract + openstreetmap-overpass (grocery file) | 44 | 44 | 0 |
| kroger-official-api | 13 | 10 | 3 (other ZIP) |

All 33 active ZIPs had a saved outline in that check. This slice did not re-query the NAS.

Owner Check of a ZIP that is not active yet still previews pins that belong to the inspected ZIP (postal code, or outline when postal code is missing). That preview does not fetch or price those stores.

Hidden rows (`stores.out_of_scope_at`) stay unused until their ZIP is active again. Cleanup: `scripts/out-of-scope-stores.ts` (dry run by default). `--apply` deletes a store only after it removes that store's identity aliases and a single-store identity. A shared identity is kept and unlinked. Price rows or any other remaining foreign key block that store. If any store is BLOCKED, `--apply` writes nothing unless `--skip-blocked` is passed. When the mass-drop guard keeps recently priced stores, the dry run lists them as kept and not planned, and `--apply` writes nothing for those stores.

CI, integration, and e2e skip live Census ZCTA fetch. `db/ci/014_ci_bootstrap_stores.sql` seeds fixture outlines for the bootstrap ZIPs so map-catalog fill and the blank-postal outline fallback can look up ZIP membership without a live request. A missing outline is still reported; it does not silently drop a store.

2026-12-30 follow-up: weekly-ad admission, morning chain counts, readiness, Owner Check, and `/owner` coverage ZIP fence use `storeBelongsToActiveZip` or `normalizeStorePostalCode`. A ZIP+4 store is counted. Out-of-scope jobs print one summary line; per-store lines are debug.
