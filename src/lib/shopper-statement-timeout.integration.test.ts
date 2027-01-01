import { afterEach, describe, expect, it } from "vitest";
import { getDbPool, isStatementTimeoutError, resetDbPoolForTests } from "@/lib/db";

describe("shopper statement timeout", () => {
  const original = process.env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS;

  afterEach(async () => {
    if (original === undefined) {
      delete process.env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS;
    } else {
      process.env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS = original;
    }
    await resetDbPoolForTests();
  });

  it("returns a statement timeout instead of hanging on a slow query", async () => {
    process.env.YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS = "1000";
    await resetDbPoolForTests();
    const shown = await getDbPool().query<{ statement_timeout: string }>(
      "show statement_timeout",
    );
    expect(shown.rows[0]?.statement_timeout).toMatch(/1s|1000ms/);
    const started = Date.now();
    await expect(getDbPool().query("select pg_sleep(8)")).rejects.toSatisfy(
      (error: unknown) => isStatementTimeoutError(error),
    );
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 15_000);
});
