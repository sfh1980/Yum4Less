import { describe, expect, it } from "vitest";
import {
  overlayRuntimeTimeoutEnv,
  RUNTIME_TIMEOUT_DEFAULTS,
} from "@/lib/runtime-timeout-settings";

describe("runtime timeout settings", () => {
  it("uses env overlays when they are in range", () => {
    expect(
      overlayRuntimeTimeoutEnv(RUNTIME_TIMEOUT_DEFAULTS, {
        NODE_ENV: "test",
        YUM4LESS_SHOPPER_STATEMENT_TIMEOUT_MS: "4000",
        YUM4LESS_FLIPP_REQUEST_TIMEOUT_MS: "2000",
      }),
    ).toEqual(
      expect.objectContaining({
        shopperStatementTimeoutMs: 4000,
        flippRequestTimeoutMs: 2000,
        ingestStatementTimeoutMs: 60000,
      }),
    );
  });
});
