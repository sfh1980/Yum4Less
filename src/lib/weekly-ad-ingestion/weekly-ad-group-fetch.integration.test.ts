import { afterAll, describe, expect, it } from "vitest";
import { getDbPool, resetDbPoolForTests } from "@/lib/db";

describe("weekly-ad group fetch migrations", () => {
  afterAll(async () => {
    await resetDbPoolForTests();
  });

  it("parks Target, keeps approval off, and stores the old flyer hash on the anchor group", async () => {
    const pool = getDbPool();
    const target = await pool.query<{
      rollout_stage: string;
      shopper_ranked: boolean;
      settings_selectable: boolean;
      promotion_blocked: boolean;
      weekly_ad_eligible: boolean;
      sale_discovery_strategy: string;
    }>(
      `
        select
          rollout_stage,
          shopper_ranked,
          settings_selectable,
          promotion_blocked,
          weekly_ad_eligible,
          sale_discovery_strategy
        from chain_registry
        where chain_id = 'target'
      `,
    );
    expect(target.rows[0]).toMatchObject({
      rollout_stage: "map_context",
      shopper_ranked: false,
      settings_selectable: false,
      promotion_blocked: true,
      weekly_ad_eligible: true,
      sale_discovery_strategy: "retailer_json",
    });

    const caps = await pool.query<{
      max_new_groups_per_night: number;
      max_fetches_per_chain_per_night: number;
    }>(
      `
        select max_new_groups_per_night, max_fetches_per_chain_per_night
        from weekly_ad_fetch_caps
        where id = 'default'
      `,
    );
    expect(Number(caps.rows[0]?.max_new_groups_per_night)).toBe(1);
    expect(Number(caps.rows[0]?.max_fetches_per_chain_per_night)).toBe(10);

    const charlotte = await pool.query<{ owner_price_approved: boolean }>(
      `
        select owner_price_approved
        from active_markets
        where zip_code = '28269'
      `,
    );
    if (charlotte.rows[0]) {
      expect(charlotte.rows[0].owner_price_approved).toBe(false);
    }

    const aldi = await pool.query<{ price_graduated: boolean }>(
      `
        select price_graduated
        from weekly_ad_group_graduation
        where chain = 'aldi' and group_key = 'anchor'
      `,
    );
    expect(aldi.rows[0]?.price_graduated).toBe(true);
    const parked = await pool.query(
      `
        select 1
        from weekly_ad_group_graduation
        where chain = 'target' and group_key = 'anchor'
      `,
    );
    expect(parked.rows).toHaveLength(0);

    await pool.query(
      `
        insert into weekly_ad_flyer_hashes (chain, content_hash, offer_count)
        values ('integration-anchor', 'abc', 1)
        on conflict (chain, group_key) do update set content_hash = excluded.content_hash
      `,
    );
    const hash = await pool.query<{ group_key: string }>(
      `select group_key from weekly_ad_flyer_hashes where chain = 'integration-anchor'`,
    );
    expect(hash.rows[0]?.group_key).toBe("anchor");
    await pool.query(`delete from weekly_ad_flyer_hashes where chain = 'integration-anchor'`);
  });
});
