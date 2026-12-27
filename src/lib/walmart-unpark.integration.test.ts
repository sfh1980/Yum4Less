import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";

describe("056 unpark Walmart", () => {
  afterAll(async () => {
    await resetDbPoolForTests();
  });

  it("ranks Walmart, keeps hybrid, starts fail-soft, and leaves Charlotte unapproved", async () => {
    const pool = getDbPool();
    await pool.query(
      readFileSync(join(process.cwd(), "db/init/056_unpark_walmart.sql"), "utf8"),
    );
    const walmart = await pool.query<{
      rollout_stage: string;
      shopper_ranked: boolean;
      settings_selectable: boolean;
      promotion_blocked: boolean;
      weekly_ad_eligible: boolean;
      sale_discovery_strategy: string;
      price_graduated: boolean;
      priced_good_nights: number;
    }>(
      `
        select
          rollout_stage,
          shopper_ranked,
          settings_selectable,
          promotion_blocked,
          weekly_ad_eligible,
          sale_discovery_strategy,
          price_graduated,
          priced_good_nights
        from chain_registry
        where chain_id = 'walmart'
      `,
    );
    expect(walmart.rows[0]).toMatchObject({
      rollout_stage: "ranked",
      shopper_ranked: true,
      settings_selectable: true,
      promotion_blocked: false,
      weekly_ad_eligible: true,
      sale_discovery_strategy: "hybrid",
      price_graduated: false,
    });
    expect(Number(walmart.rows[0]?.priced_good_nights)).toBe(0);

    const graduation = await pool.query<{
      priced_good_nights: number;
      price_graduated: boolean;
    }>(
      `
        select priced_good_nights, price_graduated
        from weekly_ad_group_graduation
        where chain = 'walmart' and group_key = 'anchor'
      `,
    );
    expect(graduation.rows[0]).toMatchObject({
      price_graduated: false,
    });
    expect(Number(graduation.rows[0]?.priced_good_nights)).toBe(0);

    const target = await pool.query<{ shopper_ranked: boolean }>(
      `select shopper_ranked from chain_registry where chain_id = 'target'`,
    );
    expect(target.rows[0]?.shopper_ranked).toBe(false);

    const charlotte = await pool.query<{ owner_price_approved: boolean }>(
      `select owner_price_approved from active_markets where zip_code = '28269'`,
    );
    if (charlotte.rows[0]) {
      expect(charlotte.rows[0].owner_price_approved).toBe(false);
    }
  });

  it("re-applies cleanly on a database that already has 048", async () => {
    const pool = getDbPool();
    const sql = readFileSync(join(process.cwd(), "db/init/056_unpark_walmart.sql"), "utf8");
    await pool.query(sql);
    const walmart = await pool.query<{ shopper_ranked: boolean; price_graduated: boolean }>(
      `
        select shopper_ranked, price_graduated
        from chain_registry
        where chain_id = 'walmart'
      `,
    );
    expect(walmart.rows[0]).toMatchObject({
      shopper_ranked: true,
      price_graduated: false,
    });
  });
});
