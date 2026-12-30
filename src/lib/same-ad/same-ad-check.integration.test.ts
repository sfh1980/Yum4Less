import { afterAll, describe, expect, it } from "vitest";
import { getDbPool } from "@/lib/db";
import {
  loadSameAdOverlapThreshold,
  loadSameAdSettings,
  saveSameAdRun,
  loadLatestSameAdReport,
} from "@/lib/same-ad/same-ad-repository";
import type { SameAdRunResult } from "@/lib/same-ad/same-ad-run";

const week = "2026-12-09";

const result: SameAdRunResult = {
  adWeek: week,
  requestCount: 2,
  durationMs: 10,
  stoppedStatus: null,
  summary: "Same-ad check: Food Lion 1/1 ZIPs match.",
  parkedFlyerLines: ["Walmart: a flyer is listed for at least one active ZIP."],
  sampleLogLines: [],
  rows: [
    {
      chainId: "food-lion",
      displayName: "Food Lion",
      mode: "flipp_regional",
      zipCode: "23005",
      storeId: "",
      match: "same",
      groupKey: "10|2026-12-09|2026-12-15",
      flyerKey: "10|2026-12-09|2026-12-15",
      validFrom: "2026-12-09",
      validThrough: "2026-12-15",
      overlapPercent: null,
      detail: null,
      shopperRanked: true,
      hasFlyer: true,
    },
  ],
};

describe("same-ad save", () => {
  it("reads the overlap cutoff from the database", async () => {
    expect(await loadSameAdOverlapThreshold()).toBe(90);
    expect(await loadSameAdSettings()).toMatchObject({
      overlapSamePercent: 90,
      samplePerRun: 3,
      pageRetryLimit: 2,
      pageRetryBudgetMs: 45000,
      rotationStartedOn: null,
    });
  });

  afterAll(async () => {
    const pool = getDbPool();
    await pool.query(`delete from same_ad_checks where ad_week = $1::date`, [week]);
    await pool.query(`delete from same_ad_runs where ad_week = $1::date and summary like 'Same-ad check: Food Lion%'`, [
      week,
    ]);
  });

  it("saves the check and does not write price rows", async () => {
    const pool = getDbPool();
    const before = await pool.query<{ n: string }>(
      `select count(*)::text as n from price_observations`,
    );
    await saveSameAdRun(result);
    const after = await pool.query<{ n: string }>(
      `select count(*)::text as n from price_observations`,
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);

    const loaded = await loadLatestSameAdReport();
    expect(loaded?.summary).toBe(result.summary);
    expect(loaded?.parkedFlyerLines).toEqual(result.parkedFlyerLines);
    expect(loaded?.labelsByZip.get("23005")?.get("food-lion")).toBe("same");
  });
});
