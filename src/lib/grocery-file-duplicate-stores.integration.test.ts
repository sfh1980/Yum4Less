import { afterEach, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";
import { listCatalogStoresNearLocation } from "@/lib/market-catalog-repository";
import {
  applyGroceryFileCleanup,
  formatGroceryFileCleanupLine,
  listGroceryFileCleanupPairs,
  listStaleOsmCatalogStores,
} from "@/lib/merge-duplicate-grocery-file-stores";
import { recordPricedNights } from "@/lib/chain-price-graduation";

const IDS = [
  "publix-8821566",
  "osm-node-8821566",
  "osm-node-8822001",
  "osm-way-8822001",
  "osm-node-8822002",
  "osm-node-8823001",
  "osm-way-8823002",
];

describe("grocery-file duplicate cleanup", () => {
  async function clearRows() {
    const pool = getDbPool();
    await pool.query(`delete from price_observations where store_id = any($1::text[])`, [IDS]);
    await pool.query(
      `delete from store_identity_aliases where store_id = any($1::text[]) or identity_id = any($1::text[])`,
      [IDS],
    );
    await pool.query(`delete from store_identities where id = any($1::text[])`, [IDS]);
    await pool.query(`delete from stores where id = any($1::text[])`, [IDS]);
  }

  afterEach(async () => {
    await clearRows();
    await resetDbPoolForTests();
  });

  it("dry-run lists the duplicate pairs, moves the only price copy, and leaves stale osm rows", async () => {
    await clearRows();
    const pool = getDbPool();
    await pool.query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id, created_at
        )
        values
          ('publix-8821566', 'Virginia Center Marketplace', 'grocery', 'Mechanicsville', 'VA', 35.500000, -80.500000, 'publix-store-locator', '8821566', now() - interval '2 days'),
          ('osm-node-8821566', 'Publix', 'grocery', 'Mechanicsville', 'VA', 35.500700, -80.500000, 'osm-extract', 'osm-node-8821566', now()),
          ('osm-node-8822001', 'Food Lion', 'grocery', 'Mechanicsville', 'VA', 35.510000, -80.500000, 'osm-extract', 'osm-node-8822001', now()),
          ('osm-way-8822001', 'Food Lion', 'grocery', 'Mechanicsville', 'VA', 35.510200, -80.500000, 'osm-extract', 'osm-way-8822001', now() - interval '5 days'),
          ('osm-node-8822002', 'Food Lion', 'grocery', 'Mechanicsville', 'VA', 35.520000, -80.500000, 'osm-extract', 'osm-node-8822002', now()),
          ('osm-node-8823001', 'Publix', 'grocery', 'Mechanicsville', 'VA', 35.530000, -80.500000, 'osm-extract', 'osm-node-8823001', now()),
          ('osm-way-8823002', '7-Eleven', 'grocery', 'Mechanicsville', 'VA', 35.540000, -80.500000, 'openstreetmap-overpass', 'osm-way-8823002', now())
      `,
    );
    await pool.query(
      `
        insert into price_observations (
          store_id, ingredient_id, price, in_stock, observed_at, source_name, source_record_id
        )
        values (
          'osm-node-8821566', 'chicken-thighs', 1.99, true, now(), 'publix-weekly-ad-scrape', 'fixture-copy'
        )
      `,
    );

    const pairs = await listGroceryFileCleanupPairs();
    const ours = pairs.filter((pair) => IDS.includes(pair.dropId) || IDS.includes(pair.keepId));
    expect(ours.map((pair) => pair.dropId).sort()).toEqual([
      "osm-node-8821566",
      "osm-way-8822001",
    ]);
    const publix = ours.find((pair) => pair.dropId === "osm-node-8821566");
    expect(publix?.keepId).toBe("publix-8821566");
    expect(publix?.rowsToMove).toBe(1);
    expect(publix?.copiesToDelete).toBe(0);
    expect(formatGroceryFileCleanupLine(publix!)).toContain("Virginia Center Marketplace");
    expect(formatGroceryFileCleanupLine(publix!)).toContain("move 1 row");
    const lion = ours.find((pair) => pair.dropId === "osm-way-8822001");
    expect(lion?.keepId).toBe("osm-node-8822001");
    expect(ours.some((pair) => pair.dropId === "osm-node-8822002")).toBe(false);
    expect(ours.some((pair) => pair.keepId === "osm-node-8823001")).toBe(false);

    const beforeApply = await listCatalogStoresNearLocation({
      latitude: 35.54,
      longitude: -80.5,
      radiusMiles: 5,
    });
    expect(beforeApply.map((store) => store.id)).not.toContain("osm-way-8823002");

    const stale = await listStaleOsmCatalogStores();
    expect(stale.map((row) => row.id)).toContain("osm-way-8823002");

    await applyGroceryFileCleanup(ours);
    const left = await pool.query<{ id: string }>(
      `select id from stores where id = any($1::text[]) order by id`,
      [IDS],
    );
    expect(left.rows.map((row) => row.id)).toEqual([
      "osm-node-8822001",
      "osm-node-8822002",
      "osm-node-8823001",
      "osm-way-8823002",
      "publix-8821566",
    ]);
    const prices = await pool.query<{ store_id: string }>(
      `select store_id from price_observations where source_record_id = 'fixture-copy'`,
    );
    expect(prices.rows.map((row) => row.store_id)).toEqual(["publix-8821566"]);
  });
});

describe("chain price graduation rows", () => {
  afterEach(async () => {
    await resetDbPoolForTests();
  });

  it("starts priced chains graduated and lets Target graduate after three good nights", async () => {
    const pool = getDbPool();
    const before = await pool.query<{
      chain_id: string;
      price_graduated: boolean;
      priced_good_nights: number;
    }>(
      `
        select chain_id, price_graduated, priced_good_nights
        from chain_registry
        where chain_id = 'target'
      `,
    );
    const target = before.rows[0];
    expect(target).toBeTruthy();
    await pool.query(
      `
        update chain_registry
        set price_graduated = false, priced_good_nights = 0
        where chain_id = 'target'
      `,
    );
    try {
      await recordPricedNights(["target"]);
      await recordPricedNights(["target"]);
      const mid = await pool.query<{ price_graduated: boolean; priced_good_nights: number }>(
        `select price_graduated, priced_good_nights from chain_registry where chain_id = 'target'`,
      );
      expect(mid.rows[0]?.price_graduated).toBe(false);
      expect(Number(mid.rows[0]?.priced_good_nights)).toBe(2);
      await recordPricedNights(["target"]);
      const done = await pool.query<{ price_graduated: boolean; priced_good_nights: number }>(
        `select price_graduated, priced_good_nights from chain_registry where chain_id = 'target'`,
      );
      expect(done.rows[0]?.price_graduated).toBe(true);
      expect(Number(done.rows[0]?.priced_good_nights)).toBe(3);
    } finally {
      await pool.query(
        `
          update chain_registry
          set price_graduated = $1, priced_good_nights = $2
          where chain_id = 'target'
        `,
        [target?.price_graduated === true, Number(target?.priced_good_nights) || 0],
      );
    }
  });
});
