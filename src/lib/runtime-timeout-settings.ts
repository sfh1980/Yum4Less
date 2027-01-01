import { applyDbPoolTimeouts, getDbPool } from "@/lib/db";

export type RuntimeTimeoutSettings = {
  shopperStatementTimeoutMs: number;
  shopperIdleInTransactionMs: number;
  ingestStatementTimeoutMs: number;
  ingestIdleInTransactionMs: number;
  flippRequestTimeoutMs: number;
  chainBudgetMs: number;
  ingestLockWaitMs: number;
};

export const RUNTIME_TIMEOUT_DEFAULTS: RuntimeTimeoutSettings = {
  shopperStatementTimeoutMs: 12000,
  shopperIdleInTransactionMs: 5000,
  ingestStatementTimeoutMs: 60000,
  ingestIdleInTransactionMs: 60000,
  flippRequestTimeoutMs: 15000,
  chainBudgetMs: 180000,
  ingestLockWaitMs: 120000,
};

function readPositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export function overlayRuntimeTimeoutEnv(
  settings: RuntimeTimeoutSettings,
  env: NodeJS.ProcessEnv = process.env,
): RuntimeTimeoutSettings {
  return {
    shopperStatementTimeoutMs: readPositiveInt(
      env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS,
      settings.shopperStatementTimeoutMs,
      1000,
      30000,
    ),
    shopperIdleInTransactionMs: readPositiveInt(
      env.YUM4LESS_SHOPPER_IDLE_IN_TRANSACTION_MS,
      settings.shopperIdleInTransactionMs,
      1000,
      30000,
    ),
    ingestStatementTimeoutMs: readPositiveInt(
      env.YUM4LESS_INGEST_STATEMENT_TIMEOUT_MS,
      settings.ingestStatementTimeoutMs,
      5000,
      300000,
    ),
    ingestIdleInTransactionMs: readPositiveInt(
      env.YUM4LESS_INGEST_IDLE_IN_TRANSACTION_MS,
      settings.ingestIdleInTransactionMs,
      5000,
      300000,
    ),
    flippRequestTimeoutMs: readPositiveInt(
      env.YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS,
      settings.flippRequestTimeoutMs,
      1000,
      60000,
    ),
    chainBudgetMs: readPositiveInt(
      env.YUM4LESS_CHAIN_BUDGET_MS,
      settings.chainBudgetMs,
      5000,
      900000,
    ),
    ingestLockWaitMs: readPositiveInt(
      env.YUM4LESS_INGEST_LOCK_WAIT_MS,
      settings.ingestLockWaitMs,
      1000,
      900000,
    ),
  };
}

let cached: RuntimeTimeoutSettings | null = null;

export function resetRuntimeTimeoutSettingsForTests(): void {
  cached = null;
}

export async function loadRuntimeTimeoutSettings(): Promise<RuntimeTimeoutSettings> {
  if (cached) {
    return overlayRuntimeTimeoutEnv(cached);
  }
  try {
    const result = await getDbPool().query<{
      shopper_statement_timeout_ms: number;
      shopper_idle_in_transaction_ms: number;
      ingest_statement_timeout_ms: number;
      ingest_idle_in_transaction_ms: number;
      flipp_request_timeout_ms: number;
      chain_budget_ms: number;
      ingest_lock_wait_ms: number;
    }>(
      `
        select
          shopper_statement_timeout_ms,
          shopper_idle_in_transaction_ms,
          ingest_statement_timeout_ms,
          ingest_idle_in_transaction_ms,
          flipp_request_timeout_ms,
          chain_budget_ms,
          ingest_lock_wait_ms
        from runtime_timeout_settings
        where id = 'default'
      `,
    );
    const row = result.rows[0];
    cached = row
      ? {
          shopperStatementTimeoutMs: Number(row.shopper_statement_timeout_ms),
          shopperIdleInTransactionMs: Number(row.shopper_idle_in_transaction_ms),
          ingestStatementTimeoutMs: Number(row.ingest_statement_timeout_ms),
          ingestIdleInTransactionMs: Number(row.ingest_idle_in_transaction_ms),
          flippRequestTimeoutMs: Number(row.flipp_request_timeout_ms),
          chainBudgetMs: Number(row.chain_budget_ms),
          ingestLockWaitMs: Number(row.ingest_lock_wait_ms),
        }
      : { ...RUNTIME_TIMEOUT_DEFAULTS };
  } catch {
    cached = { ...RUNTIME_TIMEOUT_DEFAULTS };
  }
  const settings = overlayRuntimeTimeoutEnv(cached);
  await applyDbPoolTimeouts(settings);
  return settings;
}
