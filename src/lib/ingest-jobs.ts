import { randomUUID } from "node:crypto";
import { getDbPool } from "@/lib/db";
import { SCHEDULED_INGEST_STEP_ORDER } from "@/lib/scheduled-ingest-pipeline";
import { logServerError } from "@/lib/server-log";

export type IngestJobKind = (typeof SCHEDULED_INGEST_STEP_ORDER)[number];

export type IngestJobRow = {
  id: string;
  kind: IngestJobKind;
  jobKey: string;
  runDate: string;
  status: "queued" | "running" | "succeeded" | "failed" | "skipped";
  priority: number;
};

const JOB_PRIORITY: Record<IngestJobKind, number> = {
  "map-catalog": 20,
  "weekly-ad": 30,
  "same-ad-check": 35,
  "snap-ensure": 40,
  "provider-sync": 50,
  "themealdb-from-sales": 60,
  "ranked-price-freshness": 90,
};

export function utcRunDate(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function ingestQueueWorkerEnabled(): boolean {
  return process.env.YUM4LESS_INGEST_QUEUE_WORKER === "1";
}

export async function enqueueScheduledIngestJobs(input?: {
  runDate?: string;
}): Promise<number> {
  const runDate = input?.runDate ?? utcRunDate();
  let inserted = 0;
  for (const kind of SCHEDULED_INGEST_STEP_ORDER) {
    const id = randomUUID();
    try {
      const result = await getDbPool().query(
        `
          insert into ingest_jobs (
            id, kind, job_key, run_date, status, priority
          )
          values ($1, $2, $3, $4::date, 'queued', $5)
          on conflict (kind, job_key, run_date) do nothing
        `,
        [id, kind, kind, runDate, JOB_PRIORITY[kind]],
      );
      inserted += result.rowCount ?? 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (kind === "same-ad-check" && /ingest_jobs_kind_check/i.test(message)) {
        logServerError("ingest-jobs.enqueue", error, { kind, runDate });
        continue;
      }
      logServerError("ingest-jobs.enqueue", error, { kind, runDate });
      throw error;
    }
  }
  return inserted;
}

/** Owner button. Runs on the ingest worker even when tonight is not changeover. */
export async function enqueueManualSameAdCheck(input?: {
  runDate?: string;
}): Promise<boolean> {
  const runDate = input?.runDate ?? utcRunDate();
  const result = await getDbPool().query(
    `
      insert into ingest_jobs (
        id, kind, job_key, run_date, status, priority
      )
      values ($1, 'same-ad-check', 'manual', $2::date, 'queued', $3)
      on conflict (kind, job_key, run_date) do nothing
    `,
    [randomUUID(), runDate, JOB_PRIORITY["same-ad-check"]],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function claimNextIngestJob(): Promise<IngestJobRow | null> {
  const result = await getDbPool().query<{
    id: string;
    kind: IngestJobKind;
    job_key: string;
    run_date: Date | string;
    status: IngestJobRow["status"];
    priority: number;
  }>(
    `
      with next as (
        select id
        from ingest_jobs
        where status = 'queued'
        order by priority asc, created_at asc
        for update skip locked
        limit 1
      )
      update ingest_jobs
      set status = 'running', started_at = now(), attempts = attempts + 1
      where id in (select id from next)
      returning id, kind, job_key, run_date, status, priority
    `,
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    kind: row.kind,
    jobKey: row.job_key,
    runDate:
      row.run_date instanceof Date
        ? row.run_date.toISOString().slice(0, 10)
        : String(row.run_date).slice(0, 10),
    status: row.status,
    priority: row.priority,
  };
}

export async function finishIngestJob(input: {
  id: string;
  status: "succeeded" | "failed" | "skipped";
  error?: string;
}): Promise<void> {
  await getDbPool().query(
    `
      update ingest_jobs
      set status = $2, finished_at = now(), last_error = $3
      where id = $1
    `,
    [input.id, input.status, input.error ?? null],
  );
}

/** A non-fatal step still finished the night. The error is the morning line's source. */
export async function markNonFatalIngestJob(input: {
  kind: IngestJobKind;
  error: string;
  runDate?: string;
}): Promise<number> {
  const runDate = input.runDate ?? utcRunDate();
  const result = await getDbPool().query(
    `
      update ingest_jobs
      set status = 'succeeded',
          finished_at = coalesce(finished_at, now()),
          last_error = $3
      where kind = $1
        and run_date = $2::date
        and status in ('queued', 'running', 'failed')
    `,
    [input.kind, runDate, input.error],
  );
  return result.rowCount ?? 0;
}

/**
 * The weekly-ad step stopped before any flyer write. A queued row becomes
 * failed so the morning note says last night did not finish, with this sentence.
 */
export async function failIngestJobByKind(input: {
  kind: IngestJobKind;
  error: string;
  runDate?: string;
}): Promise<number> {
  const runDate = input.runDate ?? utcRunDate();
  const result = await getDbPool().query(
    `
      update ingest_jobs
      set status = 'failed',
          finished_at = now(),
          last_error = $3
      where kind = $1
        and run_date = $2::date
        and status in ('queued', 'running')
    `,
    [input.kind, runDate, input.error],
  );
  return result.rowCount ?? 0;
}
