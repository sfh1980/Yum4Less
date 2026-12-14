/**
 * Waits out the official Postgres image's first-start restart.
 *
 * On an empty data directory the entrypoint starts a temporary server, runs
 * init, stops that server, then execs Postgres as the main process. pg_isready
 * succeeds on the temporary server. Migrations must wait until the server that
 * stays up is accepting connections.
 */

export const POSTGRES_READY_TIMEOUT_MS = 300_000;
export const POSTGRES_READY_GAP_MS = 1000;
const POSTGRES_RESTART_ERROR =
  /the database system is shutting down|the database system is starting up/i;

/**
 * @param {unknown} error
 */
export function isPostgresRestartError(error) {
  const details = /** @type {{ message?: string, stderr?: string | Buffer, stdout?: string | Buffer }} */ (
    error
  );
  const text = [details?.message, details?.stderr, details?.stdout]
    .map((part) => (Buffer.isBuffer(part) ? part.toString("utf8") : String(part ?? "")))
    .join("\n");
  return POSTGRES_RESTART_ERROR.test(text);
}

/**
 * @param {() => unknown} probe
 */
function probeOk(probe) {
  try {
    return Boolean(probe());
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   pgIsReady: () => boolean,
 *   selectOne: () => boolean,
 *   pastFirstStart?: () => boolean,
 *   sleep: (ms: number) => void,
 *   now?: () => number,
 *   timeoutMs?: number,
 *   gapMs?: number,
 * }} probes
 */
export function waitForPostgresPastFirstStart(probes) {
  const timeoutMs = probes.timeoutMs ?? POSTGRES_READY_TIMEOUT_MS;
  const gapMs = probes.gapMs ?? POSTGRES_READY_GAP_MS;
  const now = probes.now ?? Date.now;
  const pastFirstStart = probes.pastFirstStart ?? (() => true);
  const deadline = now() + timeoutMs;
  let last = "pg_isready had not succeeded";

  while (now() < deadline) {
    const ready = probeOk(probes.pgIsReady);
    const started = probeOk(pastFirstStart);
    if (!ready || !started) {
      last = !ready
        ? "pg_isready had not succeeded"
        : "pg_isready succeeded, but the container main process is not Postgres yet (first-start init is still running)";
      probes.sleep(Math.min(gapMs, Math.max(0, deadline - now())));
      continue;
    }

    if (!probeOk(probes.selectOne)) {
      last = "pg_isready succeeded, but select 1 failed";
      probes.sleep(Math.min(gapMs, Math.max(0, deadline - now())));
      continue;
    }

    probes.sleep(Math.min(gapMs, Math.max(0, deadline - now())));
    if (now() >= deadline) {
      last = "the stable check reached the timeout before the second select 1";
      break;
    }

    if (probeOk(probes.selectOne) && probeOk(probes.pgIsReady) && probeOk(pastFirstStart)) {
      return;
    }

    last =
      "the second select 1 failed. Postgres restarted during the one-second stable check";
  }

  throw new Error(
    `Timed out waiting for Postgres to finish its first-start restart (${timeoutMs}ms). ${last}. Migrations were not applied.`,
  );
}

/**
 * Runs apply once. On a first-start shutdown or startup error, waits and runs it once more.
 *
 * @param {() => void} apply
 * @param {() => void} waitForReady
 */
export function applySqlOnceWithRestartRetry(apply, waitForReady) {
  try {
    apply();
  } catch (error) {
    if (!isPostgresRestartError(error)) {
      throw error;
    }
    console.log(
      "Postgres restarted during a migration file (shutting down or starting up). Waiting until it stays up, then applying that file once more.",
    );
    waitForReady();
    apply();
  }
}
