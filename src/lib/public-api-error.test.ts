import { describe, expect, it, vi } from "vitest";
import { publicApiErrorResponse } from "@/lib/public-api-error";

vi.mock("@/lib/server-log", () => ({
  logServerError: vi.fn(),
}));

describe("publicApiErrorResponse", () => {
  it("returns a clean shopper timeout instead of the generic failure", async () => {
    const response = publicApiErrorResponse(
      "api.market-search.POST",
      { code: "57014", message: "canceling statement due to statement timeout" },
      "Market search failed.",
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: "The store lookup timed out. Try again.",
    });
  });
});
