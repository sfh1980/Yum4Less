import { describe, expect, it } from "vitest";
import {
  WeeklyAdChainBudgetError,
  withChainTimeBudget,
} from "@/lib/weekly-ad-ingestion/weekly-ad-chain-budget";

describe("weekly-ad chain budget", () => {
  it("rejects a chain that runs past the budget", async () => {
    await expect(
      withChainTimeBudget("kroger", 30, () => new Promise(() => undefined)),
    ).rejects.toBeInstanceOf(WeeklyAdChainBudgetError);
  });
});
