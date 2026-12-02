import { getWeeklyAdBrowserContextOptions } from "@/lib/weekly-ad-ingestion/weekly-ad-browser-profile";
import {
  storePageShowedNoAd,
  weeklyAdPageLooksBlocked,
} from "@/lib/weekly-ad-ingestion/weekly-ad-harvest-gap";
import {
  appendEmbeddedWeeklyAdJson,
  attachWeeklyAdNetworkCapture,
  clickFirstMatchingSelector,
  fetchBrowserWithRetries,
  fetchWeeklyAdHtmlOverHttp,
  fetchWithRetries,
  scrollPageForLazyContent,
} from "@/lib/weekly-ad-ingestion/weekly-ad-fetch-helpers";

export const WALMART_BROWSER_FETCH_TIMEOUT_MS = 90_000;
export const WALMART_BROWSER_RETRY_COUNT = 2;

const WALMART_NETWORK_URL_PATTERN =
  /walmart|flipp|weekly|promo|offer|product|graphql|flyer|publication|wishabi|circula/i;

const WALMART_WAIT_SELECTOR =
  "#weekly-ad-offers-data, [data-weekly-ad-product], [data-automation-id*='weekly'], [data-testid*='weekly'], script#__NEXT_DATA__";

const WALMART_LAUNCH_ARGS = [
  "--disable-http2",
  "--disable-blink-features=AutomationControlled",
];

export type WalmartWeeklyAdPageReport = {
  browserTried: boolean;
  browserFailed: boolean;
  browserError?: string;
  waitSelectorMatched: boolean;
  httpTried: boolean;
  httpFailed: boolean;
  httpStatus?: number;
  htmlLength: number;
  blockedPage: boolean;
  showedNoAd: boolean;
  networkJsonBodyCount: number;
};

export type WalmartWeeklyAdFetchResult = {
  html: string;
  method: "http" | "browser";
  networkJsonBodies: string[];
  waitSelectorMatched: boolean;
  attempts: number;
  browserFailed?: boolean;
  report: WalmartWeeklyAdPageReport;
};

const WALMART_ERROR_TEXT_MAX = 120;

export function clipWalmartErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (collapsed.length <= WALMART_ERROR_TEXT_MAX) {
    return collapsed;
  }
  return collapsed.slice(0, WALMART_ERROR_TEXT_MAX);
}

function httpStatusFromError(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && Number.isInteger(status)) {
      return status;
    }
  }
  const message = error instanceof Error ? error.message : "";
  const match = message.match(/\bHTTP\s+(\d{3})\b/i);
  return match ? Number(match[1]) : undefined;
}

function httpBodyFromError(error: unknown): string {
  if (error && typeof error === "object" && "body" in error) {
    const body = (error as { body?: unknown }).body;
    return typeof body === "string" ? body : "";
  }
  return "";
}

export function formatWalmartPageDetail(report: WalmartWeeklyAdPageReport): string {
  const browser = !report.browserTried
    ? "browser not tried"
    : report.browserFailed
      ? `browser failed${report.browserError ? ` (${report.browserError})` : ""}`
      : `browser ok wait=${report.waitSelectorMatched ? "yes" : "no"}`;
  const http = !report.httpTried
    ? "http not tried"
    : report.httpStatus !== undefined
      ? `http ${report.httpStatus}`
      : report.httpFailed
        ? "http failed"
        : "http ok";
  return `page: ${browser}, ${http}, html ${report.htmlLength} chars, blocked=${report.blockedPage ? "yes" : "no"}, showedNoAd=${report.showedNoAd ? "yes" : "no"}`;
}

function buildWalmartPageReport(input: {
  browserTried: boolean;
  browserFailed: boolean;
  browserError?: string;
  waitSelectorMatched: boolean;
  httpTried: boolean;
  httpFailed: boolean;
  httpStatus?: number;
  html: string;
  blockedSourceHtml: string;
  networkJsonBodyCount: number;
}): WalmartWeeklyAdPageReport {
  return {
    browserTried: input.browserTried,
    browserFailed: input.browserFailed,
    browserError: input.browserError,
    waitSelectorMatched: input.waitSelectorMatched,
    httpTried: input.httpTried,
    httpFailed: input.httpFailed,
    httpStatus: input.httpStatus,
    htmlLength: input.html.length,
    blockedPage:
      weeklyAdPageLooksBlocked(input.html) ||
      weeklyAdPageLooksBlocked(input.blockedSourceHtml),
    showedNoAd: storePageShowedNoAd(input.html),
    networkJsonBodyCount: input.networkJsonBodyCount,
  };
}

export type WalmartWeeklyAdFetcherDeps = {
  fetchHttpHtml?: (url: string) => Promise<string>;
  fetchBrowserPage?: (input: {
    url: string;
    waitSelector: string;
    timeoutMs: number;
  }) => Promise<{
    html: string;
    networkJsonBodies: string[];
    waitSelectorMatched: boolean;
  }>;
};

type WalmartHttpAttempt = {
  ok: boolean;
  status?: number;
  body: string;
};

async function readWalmartHttpAttempt(
  url: string,
  fetchHttp?: (url: string) => Promise<string>,
): Promise<WalmartHttpAttempt> {
  if (fetchHttp) {
    try {
      const html = await fetchHttp(url);
      return { ok: true, status: 200, body: html };
    } catch (error) {
      return {
        ok: false,
        status: httpStatusFromError(error),
        body: httpBodyFromError(error),
      };
    }
  }

  try {
    const response = await fetchWithRetries(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        return await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: "text/html,application/xhtml+xml,application/json",
            "Accept-Language": "en-US,en;q=0.9",
            "User-Agent": getWeeklyAdBrowserContextOptions().userAgent,
          },
          cache: "no-store",
        });
      } finally {
        clearTimeout(timeout);
      }
    });
    const body = await response.text();
    if (!response.ok) {
      return { ok: false, status: response.status, body };
    }
    return { ok: true, status: response.status, body };
  } catch (error) {
    return {
      ok: false,
      status: httpStatusFromError(error),
      body: "",
    };
  }
}

function walmartHttpFetchResult(input: {
  browserTried: boolean;
  browserFailed: boolean;
  browserError?: string;
  attempts: number;
  attempt: WalmartHttpAttempt;
}): WalmartWeeklyAdFetchResult {
  const html = input.attempt.ok ? input.attempt.body : "";
  return {
    html,
    method: "http",
    networkJsonBodies: [],
    waitSelectorMatched: false,
    attempts: input.attempts,
    ...(input.browserFailed ? { browserFailed: true as const } : {}),
    report: buildWalmartPageReport({
      browserTried: input.browserTried,
      browserFailed: input.browserFailed,
      browserError: input.browserError,
      waitSelectorMatched: false,
      httpTried: true,
      httpFailed: !input.attempt.ok,
      httpStatus: input.attempt.status,
      html,
      blockedSourceHtml: input.attempt.body,
      networkJsonBodyCount: 0,
    }),
  };
}

export async function fetchWalmartWeeklyAdPage(input: {
  url: string;
  deps?: WalmartWeeklyAdFetcherDeps;
}): Promise<WalmartWeeklyAdFetchResult> {
  const fetchBrowser = input.deps?.fetchBrowserPage ?? fetchWalmartWeeklyAdWithBrowser;
  const browserDisabled = process.env.YUM4LESS_WEEKLY_AD_NO_BROWSER === "1";

  if (!browserDisabled) {
    try {
      const browserResult = await fetchBrowserWithRetries(
        () =>
          fetchBrowser({
            url: input.url,
            waitSelector: WALMART_WAIT_SELECTOR,
            timeoutMs: WALMART_BROWSER_FETCH_TIMEOUT_MS,
          }),
        WALMART_BROWSER_RETRY_COUNT,
      );
      return {
        html: browserResult.html,
        method: "browser",
        networkJsonBodies: browserResult.networkJsonBodies,
        waitSelectorMatched: browserResult.waitSelectorMatched,
        attempts: browserResult.attempts,
        report: buildWalmartPageReport({
          browserTried: true,
          browserFailed: false,
          waitSelectorMatched: browserResult.waitSelectorMatched,
          httpTried: false,
          httpFailed: false,
          html: browserResult.html,
          blockedSourceHtml: browserResult.html,
          networkJsonBodyCount: browserResult.networkJsonBodies.length,
        }),
      };
    } catch (error) {
      const attempt = await readWalmartHttpAttempt(input.url, input.deps?.fetchHttpHtml);
      const result = walmartHttpFetchResult({
        browserTried: true,
        browserFailed: true,
        browserError: clipWalmartErrorText(error),
        attempts: WALMART_BROWSER_RETRY_COUNT + 1,
        attempt,
      });
      result.browserFailed = true;
      return result;
    }
  }

  const attempt = await readWalmartHttpAttempt(input.url, input.deps?.fetchHttpHtml);
  const result = walmartHttpFetchResult({
    browserTried: false,
    browserFailed: false,
    attempts: 1,
    attempt,
  });
  if (!attempt.ok) {
    result.browserFailed = true;
  }
  return result;
}

export async function fetchWalmartWeeklyAdHtmlOverHttp(url: string): Promise<string> {
  return fetchWeeklyAdHtmlOverHttp({ url, timeoutMs: 15_000 });
}

export async function fetchWalmartWeeklyAdWithBrowser(input: {
  url: string;
  waitSelector: string;
  timeoutMs: number;
}): Promise<{
  html: string;
  networkJsonBodies: string[];
  waitSelectorMatched: boolean;
}> {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: true,
    args: WALMART_LAUNCH_ARGS,
  });
  const networkJsonBodies: string[] = [];

  try {
    const context = await browser.newContext(getWeeklyAdBrowserContextOptions());
    const page = await context.newPage();
    page.setDefaultTimeout(input.timeoutMs);

    attachWeeklyAdNetworkCapture(page, networkJsonBodies, WALMART_NETWORK_URL_PATTERN, {
      allowGraphqlUrl: true,
    });

    await page.goto(input.url, {
      waitUntil: "domcontentloaded",
      timeout: input.timeoutMs,
    });

    await clickFirstMatchingSelector(page, [
      "#onetrust-accept-btn-handler",
      'button:has-text("Accept All")',
      'button:has-text("Accept")',
      'button:has-text("Continue")',
    ]);
    await page.waitForTimeout(2_000);

    let waitSelectorMatched = false;
    try {
      await page.waitForSelector(input.waitSelector, {
        timeout: Math.min(input.timeoutMs, 20_000),
      });
      waitSelectorMatched = true;
    } catch {
      // Continue with partial hydration.
    }

    try {
      await page.waitForLoadState("networkidle", {
        timeout: Math.min(input.timeoutMs, 15_000),
      });
    } catch {
      // Continue with partial hydration.
    }

    await scrollPageForLazyContent(page);
    await page.waitForTimeout(3_000);
    await appendEmbeddedWeeklyAdJson(page, networkJsonBodies);

    const nextData = await page.evaluate(() => {
      const script = document.getElementById("__NEXT_DATA__");
      return script?.textContent?.trim() ?? null;
    });
    if (nextData) {
      networkJsonBodies.push(nextData);
    }

    return {
      html: await page.content(),
      networkJsonBodies,
      waitSelectorMatched,
    };
  } finally {
    await browser.close();
  }
}
