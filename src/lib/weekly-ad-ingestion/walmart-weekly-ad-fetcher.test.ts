import { describe, expect, it } from "vitest";
import { fetchWalmartWeeklyAdPage } from "@/lib/weekly-ad-ingestion/walmart-weekly-ad-fetcher";

describe("fetchWalmartWeeklyAdPage report", () => {
  it("reports a browser failure and an http failure without throwing", async () => {
    const result = await fetchWalmartWeeklyAdPage({
      url: "https://example.test/weekly-ad",
      deps: {
        fetchBrowserPage: async () => {
          throw new Error("timeout");
        },
        fetchHttpHtml: async () => {
          throw new Error("connect failed");
        },
      },
    });

    expect(result.html).toBe("");
    expect(result.browserFailed).toBe(true);
    expect(result.report).toMatchObject({
      browserTried: true,
      browserFailed: true,
      browserError: "timeout",
      httpTried: true,
      httpFailed: true,
      htmlLength: 0,
      blockedPage: false,
      showedNoAd: false,
      networkJsonBodyCount: 0,
    });
  });

  it("keeps empty html on HTTP 403 and records the block page", async () => {
    const result = await fetchWalmartWeeklyAdPage({
      url: "https://example.test/weekly-ad",
      deps: {
        fetchBrowserPage: async () => {
          throw new Error("timeout");
        },
        fetchHttpHtml: async () => {
          const error = new Error("HTTP 403") as Error & { status: number; body: string };
          error.status = 403;
          error.body = "<html><body>Access Denied</body></html>";
          throw error;
        },
      },
    });

    expect(result.html).toBe("");
    expect(result.report.httpStatus).toBe(403);
    expect(result.report.blockedPage).toBe(true);
    expect(result.report.htmlLength).toBe(0);
    expect(result.report.showedNoAd).toBe(false);
  });

  it("returns browser html unchanged when the browser fetch works", async () => {
    const html = "<!doctype html><html><body><p>Weekly ad</p></body></html>";
    const result = await fetchWalmartWeeklyAdPage({
      url: "https://example.test/weekly-ad",
      deps: {
        fetchBrowserPage: async () => ({
          html,
          networkJsonBodies: ["{}"],
          waitSelectorMatched: true,
        }),
        fetchHttpHtml: async () => {
          throw new Error("http should not run");
        },
      },
    });

    expect(result.html).toBe(html);
    expect(result.method).toBe("browser");
    expect(result.browserFailed).toBeUndefined();
    expect(result.report).toMatchObject({
      browserTried: true,
      browserFailed: false,
      waitSelectorMatched: true,
      httpTried: false,
      htmlLength: html.length,
      networkJsonBodyCount: 1,
    });
  });
});
