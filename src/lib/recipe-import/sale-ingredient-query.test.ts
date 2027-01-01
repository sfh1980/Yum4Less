import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbPool } = vi.hoisted(() => ({
  getDbPool: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  getDbPool,
}));

import { getSaleIngredientIdsForRanking } from "@/lib/recipe-import/recipe-ranking-eligibility";
import { getOnSaleCatalogIngredientIds } from "@/lib/recipe-import/sale-ingredient-query";
import { resetRankedPriceWindowSqlForTests } from "@/lib/ranked-price-cache-policy";

describe("sale ingredient query freshness gating", () => {
  beforeEach(() => {
    resetRankedPriceWindowSqlForTests();
    getDbPool.mockReset();
  });

  it("uses the shared 24-hour freshness gate so stale weekly-ad rows are excluded", async () => {
    const query = vi.fn().mockImplementation((sql: string) => {
      if (sql.includes("from active_markets") && !sql.includes("price_observations")) {
        return Promise.resolve({ rows: [{ zip_code: "23111" }] });
      }
      if (sql.includes("from zip_geocode_cache")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("from active_zip_scope_settings")) {
        return Promise.resolve({ rows: [{ max_priced_drop_share: 0.2 }] });
      }
      if (sql.includes("from stores") && !sql.includes("price_observations")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("from stores") && sql.includes("price_observations")) {
        return Promise.resolve({ rows: [] });
      }
      if (sql.includes("update stores")) {
        return Promise.resolve({ rows: [], rowCount: 0 });
      }
      if (sql.includes("information_schema.columns")) {
        return Promise.resolve({ rows: [{ present: true }] });
      }
      expect(sql).toContain("po.valid_from is null or po.valid_from <= now()");
      expect(sql).toContain(
        "coalesce(po.last_verified_at, po.observed_at) >= now() - interval '24 hours'",
      );

      if (sql.includes("join ingredients")) {
        return Promise.resolve({
          rows: [{ ingredient_id: "broccoli", name: "Broccoli" }],
        });
      }

      return Promise.resolve({
        rows: [{ ingredient_id: "broccoli" }],
      });
    });

    getDbPool.mockReturnValue({ query });

    await expect(getOnSaleCatalogIngredientIds()).resolves.toEqual([
      { ingredientId: "broccoli", ingredientName: "Broccoli" },
    ]);
    await expect(getSaleIngredientIdsForRanking()).resolves.toEqual(new Set(["broccoli"]));
  });
});
