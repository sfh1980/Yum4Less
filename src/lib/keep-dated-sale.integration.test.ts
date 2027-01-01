import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";
import { loadRankedPriceObservations } from "@/lib/market-pricing-repository";
import {
  insertPriceObservation,
  purgeStaleRankedPriceObservations,
} from "@/lib/price-observation-writes";
import { KEEP_DATED_SALE_UNSEEN_DAYS_ENV } from "@/lib/ranked-price-cache-policy";
import { formatIngredientPriceAge } from "@/lib/sale-ingredient-offers";
import { queryRankedPriceFreshness } from "@/lib/ingest/ingest-freshness-heartbeat";

const STORE_ID = "keep-dated-sale-store";
const SOURCE = "keep-dated-weekly-ad-scrape";

async function removeRowsThisTestCreated() {
  const pool = getDbPool();
  await pool.query(
    `delete from price_observations where source_record_id like 'keep-dated-%'`,
  );
  await pool.query(`delete from stores where id = $1`, [STORE_ID]);
}

describe("keep dated sales", () => {
  const originalUnseenDays = process.env[KEEP_DATED_SALE_UNSEEN_DAYS_ENV];

  beforeEach(async () => {
    await removeRowsThisTestCreated();
    await getDbPool().query(
      `
        insert into stores (
          id, name, kind, city, state, latitude, longitude, source_name, source_store_id
        ) values (
          $1, 'Keep Dated Sale', 'grocery', 'Test', 'VA', 37.000000, -77.000000,
          $2, $1
        )
      `,
      [STORE_ID, SOURCE],
    );
  });

  afterEach(async () => {
    if (originalUnseenDays === undefined) {
      delete process.env[KEEP_DATED_SALE_UNSEEN_DAYS_ENV];
    } else {
      process.env[KEEP_DATED_SALE_UNSEEN_DAYS_ENV] = originalUnseenDays;
    }
    await removeRowsThisTestCreated();
    await resetDbPoolForTests();
  });

  it("keeps the Tuesday Lidl shape, drops unseen undated and ended rows, and keeps the current offer beside a cheaper future one", async () => {
    delete process.env[KEEP_DATED_SALE_UNSEEN_DAYS_ENV];
    const now = Date.now();
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "broccoli",
      price: 1.29,
      saleLabel: "This week",
      observedAt: new Date(now - 36 * 3_600_000),
      lastVerifiedAt: new Date(now - 36 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-lidl-tuesday",
      confidenceScore: 0.9,
      notes: "printed end still ahead, missed by the night search",
      validThrough: new Date(now + 24 * 3_600_000),
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "chicken-thighs",
      price: 2.49,
      saleLabel: "Unseen too long",
      observedAt: new Date(now - 4 * 24 * 3_600_000),
      lastVerifiedAt: new Date(now - 4 * 24 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-unseen",
      confidenceScore: 0.9,
      notes: "printed end ahead but last seen past the keep window",
      validThrough: new Date(now + 2 * 24 * 3_600_000),
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "black-beans",
      price: 0.89,
      saleLabel: "No printed end",
      observedAt: new Date(now - 25 * 3_600_000),
      lastVerifiedAt: new Date(now - 25 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-undated",
      confidenceScore: 0.9,
      notes: "no printed end, older than 24 hours",
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "lemon",
      price: 0.5,
      saleLabel: "Ended",
      observedAt: new Date(now),
      lastVerifiedAt: new Date(now),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-expired",
      confidenceScore: 0.9,
      notes: "printed end already passed",
      validThrough: new Date(now - 3_600_000),
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "whole-milk",
      price: 4,
      saleLabel: "Current",
      observedAt: new Date(now - 30 * 3_600_000),
      lastVerifiedAt: new Date(now - 30 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-current",
      confidenceScore: 0.9,
      notes: "current offer last seen more than 24 hours ago",
      validThrough: new Date(now + 24 * 3_600_000),
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "whole-milk",
      price: 2,
      saleLabel: "Next week",
      observedAt: new Date(now),
      lastVerifiedAt: new Date(now),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-future",
      confidenceScore: 0.9,
      notes: "cheaper offer that has not started",
      validFrom: new Date(now + 7 * 24 * 3_600_000),
      validThrough: new Date(now + 14 * 24 * 3_600_000),
    });

    await purgeStaleRankedPriceObservations({ sourceName: SOURCE });

    const left = await getDbPool().query<{ source_record_id: string }>(
      `
        select source_record_id
        from price_observations
        where store_id = $1
          and source_record_id like 'keep-dated-%'
        order by source_record_id
      `,
      [STORE_ID],
    );
    expect(left.rows.map((row) => row.source_record_id)).toEqual([
      "keep-dated-current",
      "keep-dated-future",
      "keep-dated-lidl-tuesday",
    ]);

    const ranked = (await loadRankedPriceObservations()).filter(
      (row) => row.storeId === STORE_ID,
    );
    expect(ranked.map((row) => `${row.ingredientId}:${row.price}`).sort()).toEqual([
      "broccoli:1.29",
      "whole-milk:4",
    ]);
  });

  it("drops a dated row once it has been unseen longer than the setting", async () => {
    process.env[KEEP_DATED_SALE_UNSEEN_DAYS_ENV] = "1";
    const now = Date.now();
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "garlic",
      price: 0.99,
      saleLabel: "Short keep",
      observedAt: new Date(now - 2 * 24 * 3_600_000),
      lastVerifiedAt: new Date(now - 2 * 24 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-short-window",
      confidenceScore: 0.9,
      notes: "inside the default 3 days, outside a 1 day setting",
      validThrough: new Date(now + 5 * 24 * 3_600_000),
    });

    await purgeStaleRankedPriceObservations({ sourceName: SOURCE });

    const left = await getDbPool().query<{ source_record_id: string }>(
      `
        select source_record_id
        from price_observations
        where store_id = $1
          and source_record_id like 'keep-dated-%'
      `,
      [STORE_ID],
    );
    expect(left.rows).toEqual([]);
    const ranked = (await loadRankedPriceObservations()).filter(
      (row) => row.storeId === STORE_ID,
    );
    expect(ranked).toEqual([]);
  });

  it("keeps shopper price age on the first observation after the same flyer is seen again", async () => {
    const now = Date.now();
    const firstObserved = new Date(now - 50 * 3_600_000);
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "broccoli",
      price: 1.49,
      saleLabel: "Same flyer",
      observedAt: firstObserved,
      lastVerifiedAt: firstObserved,
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-repeat-flyer",
      confidenceScore: 0.9,
      notes: "first observation two nights ago",
      validThrough: new Date(now + 2 * 24 * 3_600_000),
    });
    await getDbPool().query(
      `
        update price_observations
        set last_verified_at = now()
        where source_record_id = 'keep-dated-repeat-flyer'
      `,
    );
    await getDbPool().query(
      `
        update price_observations
        set last_verified_at = now()
        where source_record_id = 'keep-dated-repeat-flyer'
      `,
    );

    const ranked = (await loadRankedPriceObservations()).filter(
      (row) => row.storeId === STORE_ID && row.ingredientId === "broccoli",
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.freshnessHoursAgo).toBeGreaterThanOrEqual(49);
    expect(ranked[0]?.freshnessHoursAgo).toBeLessThan(52);
  });

  it("keeps a dated sale re-seen for five nights while the printed end is still ahead", async () => {
    const now = Date.now();
    const printedEnd = new Date(now + 2 * 24 * 3_600_000);
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "broccoli",
      price: 1.19,
      saleLabel: "Five nights",
      observedAt: new Date(now - 5 * 24 * 3_600_000),
      lastVerifiedAt: new Date(now - 5 * 24 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-five-nights",
      confidenceScore: 0.9,
      notes: "first seen five nights ago",
      validThrough: printedEnd,
    });
    for (let night = 0; night < 5; night += 1) {
      await getDbPool().query(
        `
          update price_observations
          set last_verified_at = now()
          where source_record_id = 'keep-dated-five-nights'
        `,
      );
    }
    await purgeStaleRankedPriceObservations({ sourceName: SOURCE });

    const left = await getDbPool().query<{ source_record_id: string }>(
      `
        select source_record_id
        from price_observations
        where source_record_id = 'keep-dated-five-nights'
      `,
    );
    expect(left.rows).toHaveLength(1);

    const ranked = (await loadRankedPriceObservations()).filter(
      (row) => row.storeId === STORE_ID && row.ingredientId === "broccoli",
    );
    expect(ranked).toHaveLength(1);
    expect(ranked[0]?.freshnessHoursAgo).toBeGreaterThanOrEqual(119);
    const label = formatIngredientPriceAge({
      freshnessHoursAgo: ranked[0]?.freshnessHoursAgo,
      validThrough: ranked[0]?.validThrough,
      lastVerifiedHoursAgo: ranked[0]?.lastVerifiedHoursAgo,
    });
    expect(label).toMatch(/From this week's ad \(through /);
    expect(label).toMatch(/Still in this week's ad/);
    expect(label).not.toMatch(/less than 1 hour/i);
  });

  it("keeps an undated row re-seen nightly and purges one unseen for more than 24 hours", async () => {
    const now = Date.now();
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "black-beans",
      price: 0.79,
      saleLabel: "Re-seen undated",
      observedAt: new Date(now - 3 * 24 * 3_600_000),
      lastVerifiedAt: new Date(now),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-undated-reseen",
      confidenceScore: 0.9,
      notes: "undated, re-seen tonight",
    });
    await insertPriceObservation({
      storeId: STORE_ID,
      ingredientId: "lemon",
      price: 0.4,
      saleLabel: "Stale undated",
      observedAt: new Date(now - 3 * 24 * 3_600_000),
      lastVerifiedAt: new Date(now - 25 * 3_600_000),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-undated-stale",
      confidenceScore: 0.9,
      notes: "undated, not re-seen for more than 24 hours",
    });

    await purgeStaleRankedPriceObservations({ sourceName: SOURCE });

    const left = await getDbPool().query<{ source_record_id: string }>(
      `
        select source_record_id
        from price_observations
        where store_id = $1
          and source_record_id like 'keep-dated-undated-%'
        order by source_record_id
      `,
      [STORE_ID],
    );
    expect(left.rows.map((row) => row.source_record_id)).toEqual([
      "keep-dated-undated-reseen",
    ]);
  });

  it("counts a re-seen chain as fresh in the morning 24-hour totals", async () => {
    const now = Date.now();
    const morningStore = await getDbPool().query<{ id: string }>(
      `select id from stores where id = 'kroger-mechanicsville' limit 1`,
    );
    const storeId = morningStore.rows[0]?.id ?? STORE_ID;
    await insertPriceObservation({
      storeId,
      ingredientId: "broccoli",
      price: 1.09,
      saleLabel: "Morning re-seen",
      observedAt: new Date(now - 50 * 3_600_000),
      lastVerifiedAt: new Date(now),
      sourceName: SOURCE,
      sourceRecordId: "keep-dated-morning-reseen",
      confidenceScore: 0.9,
      notes: "first seen two nights ago, re-seen this morning",
      validThrough: new Date(now + 2 * 24 * 3_600_000),
    });

    const freshness = await queryRankedPriceFreshness(getDbPool());
    const row = freshness.bySource.find((entry) => entry.sourceName === SOURCE);
    expect(row?.freshCount ?? 0).toBeGreaterThanOrEqual(1);
  });
});
