import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decideStoreActiveZipScope,
  filterStoresInActiveZipScope,
  loadActiveZipScopeSnapshot,
  stampNullPostalCodesFromSavedOutlines,
} from "@/lib/active-zip-scope";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";
import { loadCatalogStores } from "@/lib/market-catalog-repository";
import { loadSameAdPlan } from "@/lib/same-ad/same-ad-plan";
import { queryRankedPriceFreshness } from "@/lib/ingest/ingest-freshness-heartbeat";
import { getOnSaleCatalogIngredientIds } from "@/lib/recipe-import/sale-ingredient-query";
import { planOutOfScopeStores } from "@/lib/out-of-scope-stores";
import { loadMorningScopeInvariantFacts } from "@/lib/owner/morning-scope-invariants";
import { loadBuiltStoreCoverageRows } from "@/lib/owner/store-coverage-repository";
import { getMarketDataSnapshot } from "@/lib/market-repository";
import { fillActiveZipFromGroceryFile } from "@/lib/grocery-file-catalog";
import { upsertCatalogStores } from "@/lib/store-catalog-sync";

const OUT_ID = "publix-scope-out-test";
const IN_ID = "publix-scope-in-test";
const FILLER_IDS = [
  "publix-scope-fill-1",
  "publix-scope-fill-2",
  "publix-scope-fill-3",
  "publix-scope-fill-4",
] as const;
const ZIP4_IN_ID = "publix-scope-zip4-in-test";
const ZIP4_OUT_ID = "publix-scope-zip4-out-test";
const GROCERY_NULL_ID = "aldi-scope-null-postal-test";
const GUARD_OUT_ID = "publix-scope-guard-out-test";

describe("active ZIP scope jobs", () => {
  async function clearRows() {
    const pool = getDbPool();
    await pool.query(`delete from price_observations where store_id = any($1::text[])`, [
      [OUT_ID, IN_ID, ...FILLER_IDS],
    ]);
    await pool.query(`delete from stores where id = any($1::text[])`, [
      [OUT_ID, IN_ID, ...FILLER_IDS],
    ]);
  }

  beforeEach(async () => {
    await clearRows();
    const pool = getDbPool();
    await pool.query(
      `
        insert into active_markets (zip_code, status, source, latitude, longitude)
        values ('23111', 'active', 'bootstrap', 37.6085, -77.3739)
        on conflict (zip_code) do update set status = 'active'
      `,
    );
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, postal_code, last_verified_at
        )
        values
          ($1, 'Publix Out', 'grocery', 'Midlothian', 'VA', 37.500000, -77.650000, 'publix-store-locator', '1592', '23112', now()),
          ($2, 'Publix In', 'grocery', 'Mechanicsville', 'VA', 37.610000, -77.330000, 'publix-store-locator', '1626', '23111', now())
      `,
      [OUT_ID, IN_ID],
    );
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, postal_code, last_verified_at
        )
        select
          filler_id,
          'Publix Fill',
          'grocery',
          'Mechanicsville',
          'VA',
          37.610000,
          -77.330000,
          'publix-store-locator',
          filler_id,
          '23111',
          now()
        from unnest($1::text[]) as filler_id
      `,
      [FILLER_IDS],
    );
    await pool.query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id, sale_label, confidence_score
        )
        values
          ($1, 'chicken-thighs', 1.99, true, now(), 'publix-weekly-ad-scrape', $1 || ':scope-out', 'Weekly ad', 0.9),
          ($2, 'chicken-thighs', 2.49, true, now(), 'publix-weekly-ad-scrape', $2 || ':scope-in', 'Weekly ad', 0.9)
      `,
      [OUT_ID, IN_ID],
    );
    await pool.query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id, sale_label, confidence_score
        )
        select filler_id, 'chicken-thighs', 2.49, true, now(), 'publix-weekly-ad-scrape', filler_id || ':scope-fill', 'Weekly ad', 0.9
        from unnest($1::text[]) as filler_id
      `,
      [FILLER_IDS],
    );
  });

  afterEach(async () => {
    await clearRows();
    await resetDbPoolForTests();
  });

  it("lets every scoped job skip the out-of-scope store", async () => {
    const snapshot = await loadActiveZipScopeSnapshot();
    expect(snapshot.ok).toBe(true);
    expect(
      decideStoreActiveZipScope(
        {
          id: OUT_ID,
          postalCode: "23112",
          latitude: 37.5,
          longitude: -77.65,
        },
        snapshot,
      ).inScope,
    ).toBe(false);

    const catalog = await loadCatalogStores();
    expect(catalog.some((store) => store.id === OUT_ID)).toBe(false);
    expect(catalog.some((store) => store.id === IN_ID)).toBe(true);

    const weeklyAd = filterStoresInActiveZipScope(
      [
        { id: OUT_ID, postalCode: "23112", latitude: 37.5, longitude: -77.65 },
        { id: IN_ID, postalCode: "23111", latitude: 37.61, longitude: -77.33 },
      ],
      snapshot,
      "weekly-ad",
    );
    expect(weeklyAd.map((store) => store.id)).toEqual([IN_ID]);

    const sameAd = await loadSameAdPlan();
    expect(sameAd.stores.some((store) => store.id === OUT_ID)).toBe(false);

    const freshnessBefore = await queryRankedPriceFreshness(getDbPool());
    const publixBefore = freshnessBefore.bySource.find(
      (row) => row.sourceName === "publix-weekly-ad-scrape",
    );
    await getDbPool().query(`delete from price_observations where store_id = $1`, [
      OUT_ID,
    ]);
    const freshnessAfter = await queryRankedPriceFreshness(getDbPool());
    const publixAfter = freshnessAfter.bySource.find(
      (row) => row.sourceName === "publix-weekly-ad-scrape",
    );
    expect(publixAfter?.totalCount ?? 0).toBe(publixBefore?.totalCount ?? 0);

    const sales = await getOnSaleCatalogIngredientIds();
    expect(sales.some((row) => row.ingredientId === "chicken-thighs")).toBe(true);

    const snapshotRead = await getMarketDataSnapshot();
    expect(snapshotRead.snapshot.stores.some((store) => store.id === OUT_ID)).toBe(
      false,
    );
    expect(snapshotRead.snapshot.stores.some((store) => store.id === IN_ID)).toBe(true);

    const coverage = await loadBuiltStoreCoverageRows();
    expect(coverage.rows.some((row) => row.storeId === OUT_ID)).toBe(false);

    const wroteOut = await upsertCatalogStores([
      {
        id: OUT_ID,
        name: "Publix Out Rewrite",
        kind: "grocery",
        city: "Midlothian",
        state: "VA",
        latitude: 37.5,
        longitude: -77.65,
        postalCode: "23112",
        sourceName: "publix-store-locator",
        sourceStoreId: "1592",
      },
    ]);
    expect(wroteOut).toBe(0);
    const rewritten = await getDbPool().query<{ name: string }>(
      `select name from stores where id = $1`,
      [OUT_ID],
    );
    expect(rewritten.rows[0]?.name).toBe("Publix Out");

    const filled = await fillActiveZipFromGroceryFile({
      zipCode: "23111",
      center: { latitude: 37.6085, longitude: -77.3739 },
      fence: { ingestMiles: 26, geometry: null },
    });
    expect(filled.upserted).toBe(0);

    const invariants = await loadMorningScopeInvariantFacts();
    expect(invariants.outsideActiveZipPricedLastDay).toBeGreaterThanOrEqual(0);

    const cleanup = await planOutOfScopeStores();
    expect(cleanup.some((row) => row.id === OUT_ID)).toBe(true);
    expect(cleanup.some((row) => row.id === IN_ID)).toBe(false);
  });
});

describe("active ZIP ZIP+4, outline fallback, and mass-drop guard", () => {
  async function clearExtraRows() {
    const pool = getDbPool();
    const ids = [ZIP4_IN_ID, ZIP4_OUT_ID, GROCERY_NULL_ID, GUARD_OUT_ID];
    await pool.query(`delete from price_observations where store_id = any($1::text[])`, [
      ids,
    ]);
    await pool.query(
      `delete from store_identity_aliases where store_id = any($1::text[])`,
      [ids],
    );
    await pool.query(
      `delete from store_identities where canonical_store_id = any($1::text[])`,
      [ids],
    );
    await pool.query(`delete from stores where id = any($1::text[])`, [ids]);
    await pool.query(
      `update active_zip_scope_settings set max_priced_drop_share = 0.20 where id = 'default'`,
    );
    await pool.query(`delete from active_zip_scope_guard_events`);
  }

  beforeEach(async () => {
    await clearExtraRows();
    await getDbPool().query(
      `
        insert into active_markets (zip_code, status, source, latitude, longitude)
        values ('23111', 'active', 'bootstrap', 37.6085, -77.3739)
        on conflict (zip_code) do update set status = 'active'
      `,
    );
  });

  afterEach(async () => {
    await clearExtraRows();
    await resetDbPoolForTests();
  });

  it("keeps ZIP+4 in an active ZIP and refuses ZIP+4 or junk outside", async () => {
    const pool = getDbPool();
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, postal_code, last_verified_at
        )
        values
          ($1, 'Publix ZIP4 In', 'grocery', 'Richmond', 'VA', 37.610000, -77.330000, 'publix-store-locator', '1596', '23111-2421', now()),
          ($2, 'Publix ZIP4 Out', 'grocery', 'Midlothian', 'VA', 37.500000, -77.650000, 'publix-store-locator', '1592', '23112-2000', now())
      `,
      [ZIP4_IN_ID, ZIP4_OUT_ID],
    );
    const snapshot = await loadActiveZipScopeSnapshot();
    expect(
      decideStoreActiveZipScope(
        {
          id: ZIP4_IN_ID,
          postalCode: "23111-2421",
          latitude: 37.61,
          longitude: -77.33,
        },
        snapshot,
      ).inScope,
    ).toBe(true);
    expect(
      decideStoreActiveZipScope(
        {
          id: ZIP4_OUT_ID,
          postalCode: "23112-2000",
          latitude: 37.5,
          longitude: -77.65,
        },
        snapshot,
      ).inScope,
    ).toBe(false);
    expect(
      decideStoreActiveZipScope(
        { id: "junk", postalCode: "2323", latitude: 37.61, longitude: -77.33 },
        snapshot,
      ).inScope,
    ).toBe(false);
    expect(
      decideStoreActiveZipScope(
        { id: "junk", postalCode: "abcde", latitude: 37.61, longitude: -77.33 },
        snapshot,
      ).inScope,
    ).toBe(false);

    const catalog = await loadCatalogStores();
    expect(catalog.some((store) => store.id === ZIP4_IN_ID)).toBe(true);
    expect(catalog.some((store) => store.id === ZIP4_OUT_ID)).toBe(false);

    const wrote = await upsertCatalogStores([
      {
        id: ZIP4_IN_ID,
        name: "Publix ZIP4 In Rewrite",
        kind: "grocery",
        city: "Richmond",
        state: "VA",
        latitude: 37.61,
        longitude: -77.33,
        postalCode: "23111-2421",
        sourceName: "publix-store-locator",
        sourceStoreId: "1596",
      },
    ]);
    expect(wrote).toBe(1);
  });

  it("keeps a grocery-file row with a null postal code inside a saved outline before any fill job", async () => {
    const pool = getDbPool();
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, postal_code, last_verified_at
        )
        values ($1, 'Aldi Grocery File', 'grocery', 'Mechanicsville', 'VA', 37.611000, -77.337000, 'osm-extract', $1, null, now())
      `,
      [GROCERY_NULL_ID],
    );
    await pool.query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id, sale_label, confidence_score
        )
        values ($1, 'chicken-thighs', 1.79, true, now(), 'aldi-weekly-ad-scrape', $1 || ':scope-null', 'Weekly ad', 0.9)
      `,
      [GROCERY_NULL_ID],
    );

    const catalog = await loadCatalogStores();
    expect(catalog.some((store) => store.id === GROCERY_NULL_ID)).toBe(true);

    const beforeStamp = await pool.query<{ postal_code: string | null }>(
      `select postal_code from stores where id = $1`,
      [GROCERY_NULL_ID],
    );
    expect(beforeStamp.rows[0]?.postal_code).toBeNull();

    await stampNullPostalCodesFromSavedOutlines();
    const afterStamp = await pool.query<{ postal_code: string | null }>(
      `select postal_code from stores where id = $1`,
      [GROCERY_NULL_ID],
    );
    expect(afterStamp.rows[0]?.postal_code).toBe("23111");

    await pool.query(`update stores set postal_code = '23220' where id = $1`, [
      GROCERY_NULL_ID,
    ]);
    await stampNullPostalCodesFromSavedOutlines();
    const preserved = await pool.query<{ postal_code: string | null }>(
      `select postal_code from stores where id = $1`,
      [GROCERY_NULL_ID],
    );
    expect(preserved.rows[0]?.postal_code).toBe("23220");
  });

  it("does not drop recently priced stores when the mass-drop guard trips", async () => {
    const pool = getDbPool();
    await pool.query(
      `update active_zip_scope_settings set max_priced_drop_share = 0.0001 where id = 'default'`,
    );
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, postal_code, last_verified_at
        )
        values ($1, 'Publix Guard Out', 'grocery', 'Midlothian', 'VA', 37.500000, -77.650000, 'publix-store-locator', '1694', '23112', now())
      `,
      [GUARD_OUT_ID],
    );
    await pool.query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id, sale_label, confidence_score
        )
        values ($1, 'chicken-thighs', 1.99, true, now(), 'publix-weekly-ad-scrape', $1 || ':guard', 'Weekly ad', 0.9)
      `,
      [GUARD_OUT_ID],
    );

    const snapshot = await loadActiveZipScopeSnapshot(undefined, {
      job: "weekly-ad",
      persistGuard: true,
    });
    expect(
      decideStoreActiveZipScope(
        {
          id: GUARD_OUT_ID,
          postalCode: "23112",
          latitude: 37.5,
          longitude: -77.65,
        },
        snapshot,
      ).inScope,
    ).toBe(true);

    const catalog = await loadCatalogStores();
    expect(catalog.some((store) => store.id === GUARD_OUT_ID)).toBe(true);

    const events = await pool.query<{ job_name: string }>(
      `select job_name from active_zip_scope_guard_events where job_name = 'weekly-ad'`,
    );
    expect(events.rows.length).toBeGreaterThan(0);
  });
});
