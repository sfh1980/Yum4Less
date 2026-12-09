export class SameAdBlockedError extends Error {
  readonly status: 403 | 429;

  constructor(status: 403 | 429) {
    super(`Same-ad check stopped on HTTP ${status}`);
    this.name = "SameAdBlockedError";
    this.status = status;
  }
}

export function blockedStatus(error: unknown): 403 | 429 | null {
  if (error instanceof SameAdBlockedError) {
    return error.status;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/\b403\b/.test(message)) {
    return 403;
  }
  if (/\b429\b/.test(message)) {
    return 429;
  }
  return null;
}

export type SameAdHttpResult =
  | { ok: true; body: unknown }
  | { ok: false; stop: true; status: 403 | 429 }
  | { ok: false; stop: false; status: number; message: string };

/**
 * One polite read. 5xx is retried. 403 and 429 stop the check and are not retried.
 */
export async function readSameAdHttp(input: {
  url: string;
  fetchImpl?: typeof fetch;
  retries?: number;
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SameAdHttpResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const retries = input.retries ?? 2;
  const backoffMs = input.backoffMs ?? 1000;
  const sleep = input.sleep ?? (async () => {});
  let lastStatus = 0;
  let lastMessage = "request failed";

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) {
      await sleep(backoffMs * attempt);
    }
    let response: Response;
    try {
      response = await fetchImpl(input.url, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : "request failed";
      continue;
    }
    if (response.status === 403 || response.status === 429) {
      return { ok: false, stop: true, status: response.status };
    }
    if (response.ok) {
      return { ok: true, body: await response.json() };
    }
    lastStatus = response.status;
    lastMessage = `HTTP ${response.status}`;
    if (response.status < 500) {
      break;
    }
  }

  return { ok: false, stop: false, status: lastStatus, message: lastMessage };
}
