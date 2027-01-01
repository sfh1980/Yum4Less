import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { resetRuntimeTimeoutSettingsForTests } from "@/lib/runtime-timeout-settings";
import { fetchFlippSearchOffersForMerchant } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";

describe("Flipp request timeout", () => {
  const originalTimeout = process.env.YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS;
  const originalRetries = process.env.YUM4LESS_WEEKLY_AD_HTTP_RETRIES;

  afterEach(() => {
    if (originalTimeout === undefined) {
      delete process.env.YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS;
    } else {
      process.env.YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS = originalTimeout;
    }
    if (originalRetries === undefined) {
      delete process.env.YUM4LESS_WEEKLY_AD_HTTP_RETRIES;
    } else {
      process.env.YUM4LESS_WEEKLY_AD_HTTP_RETRIES = originalRetries;
    }
    resetRuntimeTimeoutSettingsForTests();
  });

  it("aborts a hanging Flipp response instead of waiting forever", async () => {
    process.env.YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS = "1000";
    process.env.YUM4LESS_WEEKLY_AD_HTTP_RETRIES = "1";
    resetRuntimeTimeoutSettingsForTests();

    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("hanging server did not bind a port");
    }

    const started = Date.now();
    await expect(
      fetchFlippSearchOffersForMerchant({
        zipCode: "23111",
        merchantName: "Kroger",
        fetchImpl: (url, init) =>
          fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).search}`, init),
      }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(8_000);

    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });
});
