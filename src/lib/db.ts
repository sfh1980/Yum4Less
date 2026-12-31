import { Pool, type PoolConfig } from "pg";

let shopperPool: Pool | undefined;
let ingestPool: Pool | undefined;
let shopperStatementTimeoutMs = 5_000;
let shopperIdleTimeoutMs = 5_000;
let ingestStatementTimeoutMs = 60_000;
let ingestIdleTimeoutMs = 60_000;

function isIngestPool(): boolean {
  return process.env.YUM4LESS_DB_POOL?.trim() === "ingest";
}

function readTimeoutMs(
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

function poolConfig(kind: "shopper" | "ingest"): PoolConfig {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not configured.");
  }
  const statementTimeout =
    kind === "ingest"
      ? readTimeoutMs(
          process.env.YUM4LESS_INGEST_STATEMENT_TIMEOUT_MS,
          ingestStatementTimeoutMs,
          5_000,
          300_000,
        )
      : readTimeoutMs(
          process.env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS,
          shopperStatementTimeoutMs,
          1_000,
          30_000,
        );
  const idleTimeout =
    kind === "ingest"
      ? readTimeoutMs(
          process.env.YUM4LESS_INGEST_IDLE_IN_TRANSACTION_MS,
          ingestIdleTimeoutMs,
          5_000,
          300_000,
        )
      : readTimeoutMs(
          process.env.YUM4LESS_SHOPPER_IDLE_IN_TRANSACTION_MS,
          shopperIdleTimeoutMs,
          1_000,
          30_000,
        );
  return {
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: kind === "ingest" ? 10_000 : 5_000,
    options: `-c statement_timeout=${statementTimeout} -c idle_in_transaction_session_timeout=${idleTimeout}`,
  };
}

export async function applyDbPoolTimeouts(input: {
  shopperStatementTimeoutMs: number;
  shopperIdleInTransactionMs: number;
  ingestStatementTimeoutMs: number;
  ingestIdleInTransactionMs: number;
}): Promise<void> {
  const changed =
    shopperStatementTimeoutMs !== input.shopperStatementTimeoutMs ||
    shopperIdleTimeoutMs !== input.shopperIdleInTransactionMs ||
    ingestStatementTimeoutMs !== input.ingestStatementTimeoutMs ||
    ingestIdleTimeoutMs !== input.ingestIdleInTransactionMs;
  shopperStatementTimeoutMs = input.shopperStatementTimeoutMs;
  shopperIdleTimeoutMs = input.shopperIdleInTransactionMs;
  ingestStatementTimeoutMs = input.ingestStatementTimeoutMs;
  ingestIdleTimeoutMs = input.ingestIdleInTransactionMs;
  if (changed) {
    await resetDbPoolForTests();
  }
}

export function getDbPool() {
  if (isIngestPool()) {
    ingestPool ??= new Pool(poolConfig("ingest"));
    return ingestPool;
  }
  shopperPool ??= new Pool(poolConfig("shopper"));
  return shopperPool;
}

export function getIngestDbPool() {
  ingestPool ??= new Pool(poolConfig("ingest"));
  return ingestPool;
}

export async function resetDbPoolForTests() {
  if (shopperPool) {
    await shopperPool.end();
    shopperPool = undefined;
  }
  if (ingestPool) {
    await ingestPool.end();
    ingestPool = undefined;
  }
}

export function isStatementTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const code = "code" in error ? String(error.code) : "";
  const message = "message" in error ? String(error.message) : "";
  return (
    code === "57014" ||
    /statement timeout|canceling statement due to statement timeout/i.test(
      message,
    )
  );
}
