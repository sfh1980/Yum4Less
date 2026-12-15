import { readBusinessTimeZone } from "@/lib/business-time-zone";
import { getDbPool } from "@/lib/db";
import { currentAdWeek } from "@/lib/same-ad/same-ad-group";
import { weeklyAdRetryDate } from "@/lib/weekly-ad-ingestion/weekly-ad-retry";
import type { WeeklyAdGroupReport } from "@/lib/weekly-ad-ingestion/weekly-ad-group-execute";
import {
  DEFAULT_MAX_FETCHES_PER_CHAIN_PER_NIGHT,
  DEFAULT_MAX_NEW_AD_GROUPS_PER_NIGHT,
  planAdGroupFetches,
  type AdGroupFetchCaps,
  type AdGroupStore,
  type PlannedAdGroup,
  type SavedAdGroupRow,
} from "@/lib/weekly-ad-ingestion/weekly-ad-group-plan";

export async function loadWeeklyAdGroupPlan(input: {
  anchorZip: string;
  pricedZipCodes: ReadonlySet<string>;
  stores: readonly AdGroupStore[];
  shopperRankedChainIds: readonly string[];
  /** Catalog store the adapter already fetches, per store-page chain. */
  nightlyAnchorStoreIdByChain?: ReadonlyMap<string, string>;
  now?: Date;
}): Promise<PlannedAdGroup[]> {
  const now = input.now ?? new Date();
  const loaded = await loadWeeklyAdGroupInputs(now);
  return planAdGroupFetches({
    anchorZip: input.anchorZip,
    nightlyAnchorStoreIdByChain: input.nightlyAnchorStoreIdByChain,
    pricedZipCodes: input.pricedZipCodes,
    approvedZipCodes: loaded.approvedZipCodes,
    stateByZip: loaded.stateByZip,
    caps: loaded.caps,
    now,
    currentAdWeek: loaded.currentAdWeek,
    stores: input.stores,
    savedRows: loaded.savedRows,
    pricedBefore: loaded.pricedBefore,
    graduated: loaded.graduated,
    shopperRankedChainIds: new Set(input.shopperRankedChainIds),
  });
}

export async function saveWeeklyAdGroupRuns(
  reports: readonly WeeklyAdGroupReport[],
  now: Date = new Date(),
): Promise<void> {
  if (reports.length === 0 || !groupDbEnabled()) {
    return;
  }
  const runDate = weeklyAdRetryDate(now);
  const pool = getDbPool();
  for (const report of reports) {
    try {
      await pool.query(
        `
          insert into weekly_ad_group_runs (
            run_date, chain, group_key, anchor_label, store_count, priced_store_count,
            status, reason, rows_written, outside_state, kind
          )
          values ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          on conflict (run_date, chain, group_key) do update set
            anchor_label = excluded.anchor_label,
            store_count = excluded.store_count,
            priced_store_count = excluded.priced_store_count,
            status = excluded.status,
            reason = excluded.reason,
            rows_written = excluded.rows_written,
            outside_state = excluded.outside_state,
            kind = excluded.kind,
            recorded_at = now()
        `,
        [
          runDate,
          report.chain,
          report.groupKey,
          report.anchorLabel || null,
          report.storeCount,
          report.pricedStoreCount,
          report.status,
          report.reason,
          report.rows,
          report.outsideState,
          report.kind,
        ],
      );
    } catch {
      return;
    }
  }
}

export async function loadLatestWeeklyAdGroupReports(): Promise<WeeklyAdGroupReport[]> {
  if (!groupDbEnabled()) {
    return [];
  }
  try {
    const result = await getDbPool().query<{
      chain: string;
      group_key: string;
      anchor_label: string | null;
      store_count: number;
      priced_store_count: number;
      status: WeeklyAdGroupReport["status"];
      reason: string | null;
      rows_written: number;
      outside_state: string | null;
      kind: WeeklyAdGroupReport["kind"];
    }>(
      `
        select
          chain, group_key, anchor_label, store_count, priced_store_count,
          status, reason, rows_written, outside_state, kind
        from weekly_ad_group_runs
        where run_date = (select max(run_date) from weekly_ad_group_runs)
        order by chain asc, group_key asc
      `,
    );
    return result.rows.map((row) => ({
      chain: row.chain,
      groupKey: row.group_key,
      hashGroupKey: row.group_key,
      anchorLabel: row.anchor_label ?? "",
      storeCount: Number(row.store_count) || 0,
      pricedStoreCount: Number(row.priced_store_count) || 0,
      action: row.status === "skipped" ? "skip" : row.kind === "fallback" ? "copy" : "fetch",
      reason: row.reason,
      rows: Number(row.rows_written) || 0,
      outsideState: row.outside_state,
      kind: row.kind,
      failLoud: false,
      newGroup: false,
      status: row.status,
    }));
  } catch {
    return [];
  }
}

async function loadWeeklyAdGroupInputs(now: Date): Promise<{
  savedRows: SavedAdGroupRow[];
  caps: AdGroupFetchCaps;
  approvedZipCodes: Set<string>;
  stateByZip: Map<string, string>;
  pricedBefore: Set<string>;
  graduated: Set<string>;
  currentAdWeek: string;
}> {
  const currentWeek = currentAdWeek(now, readBusinessTimeZone());
  const empty = {
    savedRows: [] as SavedAdGroupRow[],
    caps: {
      maxNewGroupsPerNight: DEFAULT_MAX_NEW_AD_GROUPS_PER_NIGHT,
      maxFetchesPerChainPerNight: DEFAULT_MAX_FETCHES_PER_CHAIN_PER_NIGHT,
    },
    approvedZipCodes: new Set<string>(),
    stateByZip: new Map<string, string>(),
    pricedBefore: new Set<string>(),
    graduated: new Set<string>(),
    currentAdWeek: currentWeek,
  };
  if (!groupDbEnabled()) {
    return empty;
  }
  const pool = getDbPool();
  try {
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
    const capRow = caps.rows[0];
    if (capRow) {
      empty.caps = {
        maxNewGroupsPerNight: Number(capRow.max_new_groups_per_night) || empty.caps.maxNewGroupsPerNight,
        maxFetchesPerChainPerNight:
          Number(capRow.max_fetches_per_chain_per_night) || empty.caps.maxFetchesPerChainPerNight,
      };
    }
  } catch {
    // Caps stay at the migration defaults when 053 is not applied yet.
  }
  try {
    const approved = await pool.query<{ zip_code: string }>(
      `
        select zip_code
        from active_markets
        where owner_price_approved
          and status = 'active'
      `,
    );
    empty.approvedZipCodes = new Set(approved.rows.map((row) => row.zip_code.trim()));
  } catch {
    // No approval column yet: every outside group waits.
  }
  try {
    const states = await pool.query<{ zip_code: string; state: string }>(
      `select zip_code, state from zip_geocode_cache`,
    );
    for (const row of states.rows) {
      if (row.zip_code && row.state) {
        empty.stateByZip.set(row.zip_code.trim(), row.state.trim());
      }
    }
  } catch {
    // State is only a morning label. A missing cache leaves the parentheses off.
  }
  try {
    const priced = await pool.query<{ chain: string; group_key: string }>(
      `
        select chain, group_key
        from weekly_ad_flyer_hashes
        where content_hash <> ''
        union
        select chain, group_key
        from weekly_ad_group_graduation
        where priced_good_nights > 0
      `,
    );
    empty.pricedBefore = new Set(priced.rows.map((row) => `${row.chain}|${row.group_key}`));
    const graduated = await pool.query<{ chain: string; group_key: string }>(
      `
        select chain, group_key
        from weekly_ad_group_graduation
        where price_graduated
      `,
    );
    empty.graduated = new Set(graduated.rows.map((row) => `${row.chain}|${row.group_key}`));
  } catch {
    // Anchor groups stay graduated in the planner even without these rows.
  }
  try {
    const run = await pool.query<{ ad_week: string }>(
      `
        select to_char(ad_week, 'YYYY-MM-DD') as ad_week
        from same_ad_runs
        order by checked_at desc
        limit 1
      `,
    );
    const adWeek = run.rows[0]?.ad_week;
    if (!adWeek) {
      return empty;
    }
    const checks = await pool.query<{
      chain_id: string;
      zip_code: string;
      store_id: string;
      match_vs_anchor: SavedAdGroupRow["match"];
      group_key: string | null;
      mode: string;
      ad_week: string;
      checked_at: Date;
    }>(
      `
        select
          chain_id,
          zip_code,
          store_id,
          match_vs_anchor,
          group_key,
          mode,
          to_char(ad_week, 'YYYY-MM-DD') as ad_week,
          checked_at
        from same_ad_checks
        where ad_week = $1::date
      `,
      [adWeek],
    );
    empty.savedRows = checks.rows.map((row) => ({
      chainId: row.chain_id,
      zipCode: row.zip_code,
      storeId: row.store_id,
      match: row.match_vs_anchor,
      groupKey: row.group_key,
      mode: row.mode,
      adWeek: row.ad_week,
      checkedAt: new Date(row.checked_at).toISOString(),
    }));
  } catch {
    // No saved check: every ZIP stays unconfirmed and uses the anchor copy.
  }
  return empty;
}

function groupDbEnabled(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
