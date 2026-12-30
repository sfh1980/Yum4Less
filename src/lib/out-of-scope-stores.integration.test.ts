import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";
import {
  applyOutOfScopeStorePlan,
  formatOutOfScopeStoreLine,
  formatOutOfScopeSummary,
  planOutOfScopeCleanup,
  type OutOfScopeStorePlan,
} from "@/lib/out-of-scope-stores";

const SINGLE_ID = "osm-node-oos-single";
const SHARED_DROP_ID = "osm-node-oos-shared-drop";
const SHARED_KEEP_ID = "publix-oos-shared-keep";
const SHARED_CANONICAL_DROP_ID = "osm-node-oos-shared-canonical";
const SHARED_CANONICAL_KEEP_ID = "publix-oos-shared-repoint";
const PRICE_ID = "osm-node-oos-priced";
const FK_ID = "osm-node-oos-fk";
const SAFE_ID = "osm-node-oos-safe";
const HIDE_ID = "publix-oos-hide";
const PROBE_TABLE = "oos_cleanup_fk_probe";

const STORE_IDS = [
  SINGLE_ID,
  SHARED_DROP_ID,
  SHARED_KEEP_ID,
  SHARED_CANONICAL_DROP_ID,
  SHARED_CANONICAL_KEEP_ID,
  PRICE_ID,
  FK_ID,
  SAFE_ID,
  HIDE_ID,
];

describe("out-of-scope store cleanup apply", () => {
  async function clearRows() {
    const pool = getDbPool();
    await pool.query(`drop table if exists ${PROBE_TABLE}`);
    await pool.query(`delete from price_observations where store_id = any($1::text[])`, [
      STORE_IDS,
    ]);
    await pool.query(
      `delete from store_identity_aliases where store_id = any($1::text[]) or identity_id = any($1::text[])`,
      [STORE_IDS],
    );
    await pool.query(
      `delete from store_identities where id = any($1::text[]) or canonical_store_id = any($1::text[])`,
      [STORE_IDS],
    );
    await pool.query(`delete from stores where id = any($1::text[])`, [STORE_IDS]);
    await pool.query(
      `update active_zip_scope_settings set max_priced_drop_share = 0.20 where id = 'default'`,
    );
  }

  async function setDropShare(share: number) {
    await getDbPool().query(
      `update active_zip_scope_settings set max_priced_drop_share = $1 where id = 'default'`,
      [share],
    );
  }

  async function insertStore(input: {
    id: string;
    name: string;
    sourceName: string;
    sourceStoreId: string;
    postalCode: string;
  }) {
    await getDbPool().query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude,
          source_name, source_store_id, postal_code, last_verified_at
        )
        values ($1, $2, 'grocery', 'Mechanicsville', 'VA', 37.500000, -77.650000, $3, $4, $5, now())
      `,
      [
        input.id,
        input.name,
        input.sourceName,
        input.sourceStoreId,
        input.postalCode,
      ],
    );
  }

  async function insertSingletonIdentity(storeId: string) {
    const pool = getDbPool();
    await pool.query(
      `insert into store_identities (id, canonical_store_id, display_name)
       values ($1, $1, $1)`,
      [storeId],
    );
    await pool.query(
      `
        insert into store_identity_aliases
          (identity_id, source_system, external_id, store_id, member_role, link_status, match_method)
        values ($1, 'osm-extract', $1, $1, 'canonical', 'confirmed', 'test')
      `,
      [storeId],
    );
  }

  async function cleanupForTestStores() {
    const cleanup = await planOutOfScopeCleanup();
    return {
      plans: cleanup.plans.filter((plan) => STORE_IDS.includes(plan.id)),
      guardKeptStores: cleanup.guardKeptStores.filter((store) =>
        STORE_IDS.includes(store.id),
      ),
    };
  }

  async function plansForTestStores(): Promise<OutOfScopeStorePlan[]> {
    return (await cleanupForTestStores()).plans;
  }

  beforeEach(async () => {
    await clearRows();
    await getDbPool().query(
      `
        insert into active_markets (zip_code, status, source, latitude, longitude)
        values ('23111', 'active', 'bootstrap', 37.6085, -77.3739)
        on conflict (zip_code) do update set status = 'active'
      `,
    );
    await setDropShare(1);
  });

  afterEach(async () => {
    await clearRows();
    await resetDbPoolForTests();
  });

  it("deletes a store and its single-store identity rows", async () => {
    await insertStore({
      id: SINGLE_ID,
      name: "Out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: SINGLE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(SINGLE_ID);

    const plans = await plansForTestStores();
    const line = formatOutOfScopeStoreLine(plans[0]!);
    expect(plans).toHaveLength(1);
    expect(plans[0]?.decision).toBe("DELETE");
    expect(line).toContain("will also remove 1 identity rows / 1 alias rows");

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(true);
    expect(result.deleted).toBe(1);

    const pool = getDbPool();
    const stores = await pool.query(`select id from stores where id = $1`, [SINGLE_ID]);
    const identities = await pool.query(
      `select id from store_identities where id = $1`,
      [SINGLE_ID],
    );
    const aliases = await pool.query(
      `select id from store_identity_aliases where store_id = $1 or identity_id = $1`,
      [SINGLE_ID],
    );
    expect(stores.rows).toHaveLength(0);
    expect(identities.rows).toHaveLength(0);
    expect(aliases.rows).toHaveLength(0);
  });

  it("keeps a shared identity and unlinks only the deleted store", async () => {
    await insertStore({
      id: SHARED_KEEP_ID,
      name: "In scope keeper",
      sourceName: "publix-store-locator",
      sourceStoreId: "88001",
      postalCode: "23111",
    });
    await insertStore({
      id: SHARED_DROP_ID,
      name: "Shared out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: SHARED_DROP_ID,
      postalCode: "23112",
    });
    const pool = getDbPool();
    await pool.query(
      `insert into store_identities (id, canonical_store_id, display_name)
       values ($1, $1, 'Keeper')`,
      [SHARED_KEEP_ID],
    );
    await pool.query(
      `
        insert into store_identity_aliases
          (identity_id, source_system, external_id, store_id, member_role, link_status, match_method)
        values
          ($1, 'publix-store-locator', '88001', $1, 'canonical', 'confirmed', 'test'),
          ($1, 'osm-extract', $2, $2, 'alias', 'confirmed', 'test')
      `,
      [SHARED_KEEP_ID, SHARED_DROP_ID],
    );

    const plans = await plansForTestStores();
    expect(plans).toHaveLength(1);
    expect(plans[0]?.id).toBe(SHARED_DROP_ID);
    expect(plans[0]?.decision).toBe("DELETE");
    expect(formatOutOfScopeStoreLine(plans[0]!)).toContain(
      `kept identity ${SHARED_KEEP_ID}; unlinked this store`,
    );

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(true);

    const identity = await pool.query(
      `select id, canonical_store_id from store_identities where id = $1`,
      [SHARED_KEEP_ID],
    );
    const remainingAlias = await pool.query(
      `select store_id from store_identity_aliases where identity_id = $1 order by store_id`,
      [SHARED_KEEP_ID],
    );
    const dropped = await pool.query(`select id from stores where id = $1`, [
      SHARED_DROP_ID,
    ]);
    expect(identity.rows[0]?.canonical_store_id).toBe(SHARED_KEEP_ID);
    expect(remainingAlias.rows.map((row) => row.store_id)).toEqual([SHARED_KEEP_ID]);
    expect(dropped.rows).toHaveLength(0);
  });

  it("keeps a shared identity when the deleted store is the canonical row", async () => {
    await insertStore({
      id: SHARED_CANONICAL_KEEP_ID,
      name: "In scope remaining store",
      sourceName: "publix-store-locator",
      sourceStoreId: "88003",
      postalCode: "23111",
    });
    await insertStore({
      id: SHARED_CANONICAL_DROP_ID,
      name: "Canonical out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: SHARED_CANONICAL_DROP_ID,
      postalCode: "23112",
    });
    const pool = getDbPool();
    await pool.query(
      `insert into store_identities (id, canonical_store_id, display_name)
       values ($1, $1, 'Shared canonical')`,
      [SHARED_CANONICAL_DROP_ID],
    );
    await pool.query(
      `
        insert into store_identity_aliases
          (identity_id, source_system, external_id, store_id, member_role, link_status, match_method)
        values
          ($1, 'osm-extract', $1, $1, 'canonical', 'confirmed', 'test'),
          ($1, 'publix-store-locator', '88003', $2, 'alias', 'confirmed', 'test')
      `,
      [SHARED_CANONICAL_DROP_ID, SHARED_CANONICAL_KEEP_ID],
    );

    const plans = await plansForTestStores();
    expect(plans).toHaveLength(1);
    expect(plans[0]?.id).toBe(SHARED_CANONICAL_DROP_ID);
    expect(formatOutOfScopeStoreLine(plans[0]!)).toContain(
      `kept identity ${SHARED_CANONICAL_DROP_ID}; unlinked this store; re-pointed canonical to ${SHARED_CANONICAL_KEEP_ID}`,
    );

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(true);

    const oldIdentity = await pool.query(
      `select id from store_identities where id = $1`,
      [SHARED_CANONICAL_DROP_ID],
    );
    const newIdentity = await pool.query<{ canonical_store_id: string }>(
      `select canonical_store_id from store_identities where id = $1`,
      [SHARED_CANONICAL_KEEP_ID],
    );
    const remainingAlias = await pool.query<{ store_id: string; member_role: string }>(
      `select store_id, member_role from store_identity_aliases where identity_id = $1`,
      [SHARED_CANONICAL_KEEP_ID],
    );
    const dropped = await pool.query(`select id from stores where id = $1`, [
      SHARED_CANONICAL_DROP_ID,
    ]);
    expect(oldIdentity.rows).toHaveLength(0);
    expect(newIdentity.rows[0]?.canonical_store_id).toBe(SHARED_CANONICAL_KEEP_ID);
    expect(remainingAlias.rows).toEqual([
      { store_id: SHARED_CANONICAL_KEEP_ID, member_role: "canonical" },
    ]);
    expect(dropped.rows).toHaveLength(0);
  });

  it("refuses a DELETE store that still has price rows", async () => {
    await insertStore({
      id: PRICE_ID,
      name: "Priced out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: PRICE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(PRICE_ID);
    await getDbPool().query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id
        )
        values ($1, 'chicken-thighs', 1.99, true, now(), 'fixture', 'oos-price')
      `,
      [PRICE_ID],
    );

    const plans = await plansForTestStores();
    expect(plans[0]?.decision).toBe("BLOCKED");
    expect(plans[0]?.blockedTable).toBe("price_observations");
    expect(formatOutOfScopeStoreLine(plans[0]!)).toContain(
      "BLOCKED: price_observations",
    );

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(false);
    const prices = await getDbPool().query(
      `select store_id from price_observations where store_id = $1`,
      [PRICE_ID],
    );
    const stores = await getDbPool().query(`select id from stores where id = $1`, [
      PRICE_ID,
    ]);
    expect(prices.rows).toHaveLength(1);
    expect(stores.rows).toHaveLength(1);
  });

  it("blocks a DELETE store that still has an unknown foreign-key reference", async () => {
    await insertStore({
      id: FK_ID,
      name: "Unknown FK pin",
      sourceName: "osm-extract",
      sourceStoreId: FK_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(FK_ID);
    const pool = getDbPool();
    await pool.query(
      `
        create table ${PROBE_TABLE} (
          id serial primary key,
          store_id text not null references stores(id)
        )
      `,
    );
    await pool.query(`insert into ${PROBE_TABLE} (store_id) values ($1)`, [FK_ID]);

    const plans = await plansForTestStores();
    expect(plans[0]?.decision).toBe("BLOCKED");
    expect(plans[0]?.blockedTable).toBe(PROBE_TABLE);
    expect(formatOutOfScopeStoreLine(plans[0]!)).toContain(`BLOCKED: ${PROBE_TABLE}`);
  });

  it("writes nothing when --apply sees a BLOCKED store", async () => {
    await insertStore({
      id: SAFE_ID,
      name: "Safe delete pin",
      sourceName: "osm-extract",
      sourceStoreId: SAFE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(SAFE_ID);
    await insertStore({
      id: HIDE_ID,
      name: "Hide pin",
      sourceName: "publix-store-locator",
      sourceStoreId: "88002",
      postalCode: "23112",
    });
    await insertStore({
      id: PRICE_ID,
      name: "Priced out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: PRICE_ID,
      postalCode: "23112",
    });
    await getDbPool().query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id
        )
        values ($1, 'chicken-thighs', 1.99, true, now(), 'fixture', 'oos-price-block')
      `,
      [PRICE_ID],
    );

    const plans = await plansForTestStores();
    expect(formatOutOfScopeSummary(plans)).toContain("BLOCKED 1");
    const dryRunLines = plans.map((plan) => formatOutOfScopeStoreLine(plan));

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(false);
    expect(result.blocked.map((plan) => plan.id)).toEqual([PRICE_ID]);

    const pool = getDbPool();
    const safe = await pool.query(`select id from stores where id = $1`, [SAFE_ID]);
    const hidden = await pool.query<{ out_of_scope_at: Date | null }>(
      `select out_of_scope_at from stores where id = $1`,
      [HIDE_ID],
    );
    expect(safe.rows).toHaveLength(1);
    expect(hidden.rows[0]?.out_of_scope_at).toBeNull();
    expect(dryRunLines.some((line) => line.startsWith("DELETE |"))).toBe(true);
    expect(dryRunLines.some((line) => line.includes("BLOCKED: price_observations"))).toBe(
      true,
    );
  });

  it("applies the rest when --skip-blocked is set", async () => {
    await insertStore({
      id: SAFE_ID,
      name: "Safe delete pin",
      sourceName: "osm-extract",
      sourceStoreId: SAFE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(SAFE_ID);
    await insertStore({
      id: PRICE_ID,
      name: "Priced out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: PRICE_ID,
      postalCode: "23112",
    });
    await getDbPool().query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id
        )
        values ($1, 'chicken-thighs', 1.99, true, now(), 'fixture', 'oos-price-skip')
      `,
      [PRICE_ID],
    );

    const plans = await plansForTestStores();
    const dryRun = plans.map((plan) => formatOutOfScopeStoreLine(plan));
    const result = await applyOutOfScopeStorePlan(plans, { skipBlocked: true });
    expect(result.applied).toBe(true);
    expect(result.deleted).toBe(1);
    expect(result.skipped.map((plan) => plan.id)).toEqual([PRICE_ID]);

    const pool = getDbPool();
    const safe = await pool.query(`select id from stores where id = $1`, [SAFE_ID]);
    const priced = await pool.query(`select id from stores where id = $1`, [PRICE_ID]);
    expect(safe.rows).toHaveLength(0);
    expect(priced.rows).toHaveLength(1);
    expect(dryRun.some((line) => line.includes("will also remove 1 identity rows / 1 alias rows"))).toBe(
      true,
    );
    expect(dryRun.some((line) => line.includes("BLOCKED: price_observations"))).toBe(true);
  });

  it("dry-run output matches what --apply does", async () => {
    await insertStore({
      id: SINGLE_ID,
      name: "Out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: SINGLE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(SINGLE_ID);
    await insertStore({
      id: HIDE_ID,
      name: "Hide pin",
      sourceName: "publix-store-locator",
      sourceStoreId: "88002",
      postalCode: "23112",
    });

    const plans = await plansForTestStores();
    const dryRun = plans.map((plan) => formatOutOfScopeStoreLine(plan));
    expect(dryRun.some((line) => line.startsWith(`DELETE | ${SINGLE_ID}`))).toBe(true);
    expect(dryRun.some((line) => line.includes("will also remove 1 identity rows / 1 alias rows"))).toBe(
      true,
    );
    expect(dryRun.some((line) => line.startsWith(`HIDE | ${HIDE_ID}`))).toBe(true);
    expect(formatOutOfScopeSummary(plans)).toBe("HIDE 1 / DELETE 1 / BLOCKED 0");

    const result = await applyOutOfScopeStorePlan(plans);
    expect(result.applied).toBe(true);
    expect(result.hidden).toBe(1);
    expect(result.deleted).toBe(1);

    const pool = getDbPool();
    const deleted = await pool.query(`select id from stores where id = $1`, [SINGLE_ID]);
    const hidden = await pool.query<{ out_of_scope_at: Date | null }>(
      `select out_of_scope_at from stores where id = $1`,
      [HIDE_ID],
    );
    const identities = await pool.query(
      `select id from store_identities where id = $1`,
      [SINGLE_ID],
    );
    expect(deleted.rows).toHaveLength(0);
    expect(hidden.rows[0]?.out_of_scope_at).not.toBeNull();
    expect(identities.rows).toHaveLength(0);
  });

  it("reports mass-drop guard keeps and writes nothing for those stores", async () => {
    await setDropShare(0.0001);
    await insertStore({
      id: SAFE_ID,
      name: "Safe delete pin",
      sourceName: "osm-extract",
      sourceStoreId: SAFE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(SAFE_ID);
    await insertStore({
      id: PRICE_ID,
      name: "Priced out of scope pin",
      sourceName: "osm-extract",
      sourceStoreId: PRICE_ID,
      postalCode: "23112",
    });
    await insertSingletonIdentity(PRICE_ID);
    await getDbPool().query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id
        )
        values ($1, 'chicken-thighs', 1.99, true, now(), 'fixture', 'oos-price-guard')
      `,
      [PRICE_ID],
    );

    const cleanup = await cleanupForTestStores();
    expect(cleanup.guardKeptStores.map((store) => store.id)).toEqual([PRICE_ID]);
    expect(cleanup.plans.map((plan) => plan.id)).toEqual([SAFE_ID]);
    expect(
      formatOutOfScopeSummary(cleanup.plans, cleanup.guardKeptStores.length),
    ).toContain("mass-drop guard kept 1 stores; not planned");

    const result = await applyOutOfScopeStorePlan(cleanup.plans);
    expect(result.applied).toBe(true);
    expect(result.deleted).toBe(1);

    const pool = getDbPool();
    const kept = await pool.query(`select id from stores where id = $1`, [PRICE_ID]);
    const prices = await pool.query(
      `select store_id from price_observations where store_id = $1`,
      [PRICE_ID],
    );
    const hidden = await pool.query<{ out_of_scope_at: Date | null }>(
      `select out_of_scope_at from stores where id = $1`,
      [PRICE_ID],
    );
    expect(kept.rows).toHaveLength(1);
    expect(prices.rows).toHaveLength(1);
    expect(hidden.rows[0]?.out_of_scope_at).toBeNull();
  });
});
