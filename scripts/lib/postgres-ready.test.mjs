import { describe, expect, it, vi } from "vitest";
import {
  POSTGRES_READY_GAP_MS,
  applySqlOnceWithRestartRetry,
  isPostgresRestartError,
  waitForPostgresPastFirstStart,
} from "./postgres-ready.mjs";

function clock() {
  let time = 0;
  return {
    now: () => time,
    sleep(ms) {
      time += ms;
    },
  };
}

describe("waitForPostgresPastFirstStart", () => {
  it("waits for pg_isready, then two select 1 checks a second apart", () => {
    const ticks = clock();
    let ready = false;
    let selects = 0;
    const sleeps = [];

    waitForPostgresPastFirstStart({
      pgIsReady: () => ready,
      selectOne: () => {
        selects += 1;
        return ready;
      },
      pastFirstStart: () => true,
      sleep(ms) {
        sleeps.push(ms);
        if (sleeps.length === 1) {
          ready = true;
        }
        ticks.sleep(ms);
      },
      now: ticks.now,
      timeoutMs: 10_000,
    });

    expect(selects).toBe(2);
    expect(sleeps[1]).toBe(POSTGRES_READY_GAP_MS);
  });

  it("does not return while the first-start helper is still the main process", () => {
    const ticks = clock();
    let pastInit = false;
    let selects = 0;

    waitForPostgresPastFirstStart({
      pgIsReady: () => true,
      selectOne: () => {
        selects += 1;
        return true;
      },
      pastFirstStart: () => pastInit,
      sleep(ms) {
        if (!pastInit) {
          pastInit = true;
        }
        ticks.sleep(ms);
      },
      now: ticks.now,
      timeoutMs: 10_000,
    });

    expect(selects).toBe(2);
    expect(ticks.now()).toBeGreaterThanOrEqual(POSTGRES_READY_GAP_MS * 2);
  });

  it("starts the stable check again when the second select 1 fails", () => {
    const ticks = clock();
    let second = false;
    let selects = 0;

    waitForPostgresPastFirstStart({
      pgIsReady: () => true,
      selectOne: () => {
        selects += 1;
        if (selects === 2) {
          return false;
        }
        if (selects > 2) {
          second = true;
        }
        return true;
      },
      pastFirstStart: () => true,
      sleep: ticks.sleep,
      now: ticks.now,
      timeoutMs: 10_000,
    });

    expect(second).toBe(true);
    expect(selects).toBe(4);
  });

  it("throws a clear timeout when Postgres never stays up", () => {
    const ticks = clock();

    expect(() =>
      waitForPostgresPastFirstStart({
        pgIsReady: () => false,
        selectOne: () => false,
        sleep: ticks.sleep,
        now: ticks.now,
        timeoutMs: 2_500,
        gapMs: 1_000,
      }),
    ).toThrow(/first-start restart \(2500ms\).*pg_isready had not succeeded.*Migrations were not applied/);
  });
});

describe("applySqlOnceWithRestartRetry", () => {
  it("applies a file again after the database shuts down", () => {
    const apply = vi
      .fn()
      .mockImplementationOnce(() => {
        const error = new Error("Command failed: docker exec -i yum4less-postgres psql");
        error.stderr = "psql: FATAL: the database system is shutting down";
        throw error;
      })
      .mockImplementationOnce(() => {});
    const waitForReady = vi.fn();

    applySqlOnceWithRestartRetry(apply, waitForReady);

    expect(waitForReady).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("retries once when the database is starting up", () => {
    const apply = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("FATAL: the database system is starting up");
      })
      .mockImplementationOnce(() => {});

    applySqlOnceWithRestartRetry(apply, () => {});

    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("does not retry a different psql failure", () => {
    const apply = vi.fn(() => {
      throw new Error("ERROR: duplicate key value violates unique constraint");
    });

    expect(() => applySqlOnceWithRestartRetry(apply, () => {})).toThrow(/duplicate key/);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("does not retry a second shutdown", () => {
    const apply = vi.fn(() => {
      throw new Error("the database system is shutting down");
    });

    expect(() => applySqlOnceWithRestartRetry(apply, () => {})).toThrow(/shutting down/);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(isPostgresRestartError(new Error("the database system is starting up"))).toBe(true);
  });
});
