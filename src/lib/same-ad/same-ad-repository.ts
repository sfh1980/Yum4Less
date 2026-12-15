import { randomUUID } from "node:crypto";
import { getDbPool } from "@/lib/db";
import type { SameAdCheckRow, SameAdRunResult } from "@/lib/same-ad/same-ad-run";
import type { SameAdMatch } from "@/lib/same-ad/same-ad-group";

export function isMissingSameAdSchema(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /relation ["']?same_ad_(checks|runs)["']? does not exist/i.test(message);
}

export async function saveSameAdRun(result: SameAdRunResult): Promise<void> {
  const pool = getDbPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`delete from same_ad_checks where ad_week = $1::date`, [result.adWeek]);
    for (const row of result.rows) {
      await client.query(
        `
          insert into same_ad_checks (
            id, ad_week, chain_id, zip_code, store_id, mode, flyer_key,
            valid_from, valid_through, match_vs_anchor, overlap_percent,
            group_key, detail, has_flyer
          )
          values (
            $1, $2::date, $3, $4, $5, $6, $7,
            $8, $9, $10, $11,
            $12, $13, $14
          )
        `,
        [
          randomUUID(),
          result.adWeek,
          row.chainId,
          row.zipCode,
          row.storeId,
          row.mode,
          row.flyerKey,
          row.validFrom,
          row.validThrough,
          row.match,
          row.overlapPercent,
          row.groupKey,
          row.detail,
          row.hasFlyer,
        ],
      );
    }
    await client.query(
      `
        insert into same_ad_runs (
          id, ad_week, request_count, duration_ms, stopped_status, summary, parked_flyer_line
        )
        values ($1, $2::date, $3, $4, $5, $6, $7)
      `,
      [
        randomUUID(),
        result.adWeek,
        result.requestCount,
        result.durationMs,
        result.stoppedStatus,
        result.summary,
        result.parkedFlyerLines.join("\n") || null,
      ],
    );
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function loadLatestSameAdReport(): Promise<{
  summary: string | null;
  parkedFlyerLines: string[];
  labelsByZip: Map<string, Map<string, SameAdMatch>>;
  groupsByZip: Map<string, Map<string, string>>;
} | null> {
  const pool = getDbPool();
  const run = await pool.query<{
    ad_week: Date | string;
    summary: string | null;
    parked_flyer_line: string | null;
  }>(
    `
      select ad_week, summary, parked_flyer_line
      from same_ad_runs
      order by checked_at desc
      limit 1
    `,
  );
  const latest = run.rows[0];
  if (!latest) {
    return null;
  }
  const checks = await pool.query<{
    chain_id: string;
    zip_code: string;
    match_vs_anchor: SameAdMatch;
    group_key: string | null;
  }>(
    `
      select chain_id, zip_code, match_vs_anchor, group_key
      from same_ad_checks
      where ad_week = $1::date
    `,
    [latest.ad_week],
  );
  const labelsByZip = new Map<string, Map<string, SameAdMatch>>();
  const groupsByZip = new Map<string, Map<string, Set<string>>>();
  for (const row of checks.rows) {
    if (!row.zip_code) {
      continue;
    }
    const chainLabels = labelsByZip.get(row.zip_code) ?? new Map<string, SameAdMatch>();
    const current = chainLabels.get(row.chain_id);
    chainLabels.set(row.chain_id, preferMatch(current, row.match_vs_anchor));
    labelsByZip.set(row.zip_code, chainLabels);
    const label = row.group_key?.trim() || row.match_vs_anchor;
    const chainGroups = groupsByZip.get(row.zip_code) ?? new Map<string, Set<string>>();
    const keys = chainGroups.get(row.chain_id) ?? new Set<string>();
    keys.add(label);
    chainGroups.set(row.chain_id, keys);
    groupsByZip.set(row.zip_code, chainGroups);
  }
  const groupLabels = new Map<string, Map<string, string>>();
  for (const [zipCode, chains] of groupsByZip) {
    const labels = new Map<string, string>();
    for (const [chainId, keys] of chains) {
      labels.set(chainId, [...keys].sort().join(", "));
    }
    groupLabels.set(zipCode, labels);
  }
  return {
    summary: latest.summary,
    parkedFlyerLines: latest.parked_flyer_line
      ? latest.parked_flyer_line.split("\n").filter(Boolean)
      : [],
    labelsByZip,
    groupsByZip: groupLabels,
  };
}

/** A proved difference wins over a sample that matched, which wins over a gap. */
function preferMatch(current: SameAdMatch | undefined, next: SameAdMatch): SameAdMatch {
  const rank: Record<SameAdMatch, number> = {
    different: 4,
    missing: 3,
    same: 2,
    unconfirmed: 1,
  };
  if (!current || rank[next] > rank[current]) {
    return next;
  }
  return current;
}

export function countCheckRows(rows: readonly SameAdCheckRow[]): number {
  return rows.length;
}

/** The overlap percent at or above which two ads are the same content. Migration 051. */
export async function loadSameAdOverlapThreshold(): Promise<number> {
  const result = await getDbPool().query<{ overlap_same_percent: string | number }>(
    `
      select overlap_same_percent
      from same_ad_settings
      where id = 'default'
    `,
  );
  const value = Number(result.rows[0]?.overlap_same_percent);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(
      "same_ad_settings.overlap_same_percent is missing. Apply migration 051.",
    );
  }
  return value;
}

/** Stores whose page or promotions were actually compared last ad week. Skips are not included. */
export async function loadPriorCheckedStoreIds(adWeek: string): Promise<string[]> {
  const result = await getDbPool().query<{ store_id: string }>(
    `
      select distinct store_id
      from same_ad_checks
      where ad_week = $1::date - 7
        and store_id <> ''
        and match_vs_anchor <> 'unconfirmed'
    `,
    [adWeek],
  );
  return result.rows.map((row) => row.store_id).filter(Boolean);
}
