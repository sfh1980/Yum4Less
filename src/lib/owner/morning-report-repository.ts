import { getDbPool } from "@/lib/db";
import type { MorningCheckState } from "@/lib/owner/morning-report";

export type StoredMorningReport = {
  reportDate: string;
  kind: "morning" | "missed";
  body: string;
  needsAttention: boolean;
  /** That morning's rows per store. Null on rows written before migration 044. */
  coverageBaseline?: Record<string, number> | null;
};

function coverageRecord(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const counts: Record<string, number> = {};
  for (const [name, raw] of Object.entries(value)) {
    const rows = typeof raw === "number" ? raw : Number(raw);
    if (name.trim() && Number.isFinite(rows)) {
      counts[name] = rows;
    }
  }
  return Object.keys(counts).length > 0 ? counts : null;
}

function dateText(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return value.slice(0, 10);
}

export async function readExternalCheck(reportDate: string): Promise<{
  codeTests: MorningCheckState;
  siteCheck: MorningCheckState;
  detail: string;
} | null> {
  const result = await getDbPool().query<{
    code_tests: MorningCheckState;
    site_check: MorningCheckState;
    detail: string;
  }>(
    `
      select code_tests, site_check, detail
      from morning_external_checks
      where check_date = $1::date
    `,
    [reportDate],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    codeTests: row.code_tests,
    siteCheck: row.site_check,
    detail: row.detail ?? "",
  };
}

/** Newest outside check before this morning whose code tests and site check both arrived. */
export async function readLatestExternalCheckBefore(reportDate: string): Promise<{
  checkDate: string;
  codeTests: MorningCheckState;
  siteCheck: MorningCheckState;
  detail: string;
} | null> {
  const result = await getDbPool().query<{
    check_date: Date | string;
    code_tests: MorningCheckState;
    site_check: MorningCheckState;
    detail: string;
  }>(
    `
      select check_date, code_tests, site_check, detail
      from morning_external_checks
      where check_date < $1::date
        and code_tests <> 'not_reported'
        and site_check <> 'not_reported'
      order by check_date desc
      limit 1
    `,
    [reportDate],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    checkDate: dateText(row.check_date),
    codeTests: row.code_tests,
    siteCheck: row.site_check,
    detail: row.detail ?? "",
  };
}

export async function saveExternalCheck(input: {
  reportDate: string;
  codeTests: MorningCheckState;
  siteCheck: MorningCheckState;
  detail: string;
}): Promise<void> {
  await getDbPool().query(
    `
      insert into morning_external_checks (
        check_date, code_tests, site_check, detail
      )
      values ($1::date, $2, $3, $4)
      on conflict (check_date) do update
      set code_tests = excluded.code_tests,
          site_check = excluded.site_check,
          detail = excluded.detail,
          received_at = now()
    `,
    [input.reportDate, input.codeTests, input.siteCheck, input.detail],
  );
}

export async function listAddedZipCodes(): Promise<Set<string>> {
  const result = await getDbPool().query<{ zip_code: string }>(
    `select zip_code from morning_zip_adds`,
  );
  return new Set(result.rows.map((row) => row.zip_code));
}

export async function listZipsWaitingForTest(
  reportDate: string,
): Promise<{ zipCode: string; addedOn: string }[]> {
  const result = await getDbPool().query<{
    zip_code: string;
    added_on: Date | string;
  }>(
    `
      select zip_code, added_on
      from morning_zip_adds
      where tested_on is null
        and added_on < $1::date
      order by added_on, zip_code
    `,
    [reportDate],
  );
  return result.rows.map((row) => ({
    zipCode: row.zip_code,
    addedOn: dateText(row.added_on),
  }));
}

export async function recordZipAdd(input: {
  zipCode: string;
  addedOn: string;
}): Promise<void> {
  await getDbPool().query(
    `
      insert into morning_zip_adds (zip_code, added_on)
      values ($1, $2::date)
      on conflict (zip_code) do nothing
    `,
    [input.zipCode, input.addedOn],
  );
}

export async function recordZipTest(input: {
  zipCode: string;
  testedOn: string;
  outcome: string;
}): Promise<void> {
  await getDbPool().query(
    `
      update morning_zip_adds
      set tested_on = $2::date,
          outcome = $3
      where zip_code = $1
    `,
    [input.zipCode, input.testedOn, input.outcome],
  );
}

export async function saveMorningReport(input: {
  reportDate: string;
  kind: "morning" | "missed";
  body: string;
  needsAttention: boolean;
  coverageBaseline?: Record<string, number> | null;
}): Promise<void> {
  await getDbPool().query(
    `
      insert into morning_reports (
        report_date, kind, body, needs_attention, coverage_baseline
      )
      values ($1::date, $2, $3, $4, $5::jsonb)
      on conflict (report_date, kind) do update
      set body = excluded.body,
          needs_attention = excluded.needs_attention,
          coverage_baseline = coalesce(
            excluded.coverage_baseline,
            morning_reports.coverage_baseline
          ),
          created_at = now()
    `,
    [
      input.reportDate,
      input.kind,
      input.body,
      input.needsAttention,
      input.coverageBaseline ? JSON.stringify(input.coverageBaseline) : null,
    ],
  );
}

/** Newest morning censuses before this date. One low morning stays in the window beside a higher one. */
export async function readRecentCoverageBaselines(
  beforeDate: string,
  mornings: number,
): Promise<(Record<string, number> | null)[]> {
  const result = await getDbPool().query<{ coverage_baseline: unknown }>(
    `
      select coverage_baseline
      from morning_reports
      where kind = 'morning'
        and report_date < $1::date
      order by report_date desc
      limit $2
    `,
    [beforeDate, mornings],
  );
  return result.rows.map((row) => coverageRecord(row.coverage_baseline));
}

export async function readMorningReport(
  reportDate: string,
): Promise<StoredMorningReport | null> {
  const result = await getDbPool().query<{
    report_date: Date | string;
    kind: "morning" | "missed";
    body: string;
    needs_attention: boolean;
  }>(
    `
      select report_date, kind, body, needs_attention
      from morning_reports
      where report_date = $1::date
        and kind = 'morning'
    `,
    [reportDate],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    reportDate: dateText(row.report_date),
    kind: row.kind,
    body: row.body,
    needsAttention: row.needs_attention,
  };
}

export async function readLatestMorningReport(): Promise<StoredMorningReport | null> {
  const result = await getDbPool().query<{
    report_date: Date | string;
    kind: "morning" | "missed";
    body: string;
    needs_attention: boolean;
  }>(
    `
      select report_date, kind, body, needs_attention
      from morning_reports
      order by report_date desc,
        case kind when 'morning' then 0 else 1 end
      limit 1
    `,
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    reportDate: dateText(row.report_date),
    kind: row.kind,
    body: row.body,
    needsAttention: row.needs_attention,
  };
}

export async function hasMorningReport(reportDate: string): Promise<boolean> {
  const result = await getDbPool().query(
    `
      select 1
      from morning_reports
      where report_date = $1::date
        and kind = 'morning'
    `,
    [reportDate],
  );
  return (result.rowCount ?? 0) > 0;
}

export function isMissingMorningReportSchema(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /does not exist/i.test(message) && /morning_/i.test(message);
}
