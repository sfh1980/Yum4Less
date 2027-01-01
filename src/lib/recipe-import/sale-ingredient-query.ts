import { loadInScopeStoreIds } from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";
import { MIN_WEEKLY_AD_MATCH_CONFIDENCE } from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-matching";
import {
  rankedPriceVisibilitySql,
  rankedPriceWindowSql,
} from "@/lib/ranked-price-cache-policy";

export type OnSaleIngredientRow = {
  ingredientId: string;
  ingredientName: string;
};

/**
 * Weekly-ad rows with an active sale label — the sale set that drives TheMealDB import.
 */
export async function getOnSaleCatalogIngredientIds(): Promise<OnSaleIngredientRow[]> {
  const pool = getDbPool();
  const inScopeStoreIds = await loadInScopeStoreIds("themealdb-from-sales");
  const windowSql = (await rankedPriceWindowSql(pool))
    .replaceAll("last_verified_at", "po.last_verified_at")
    .replaceAll("observed_at", "po.observed_at")
    .replaceAll("valid_through", "po.valid_through")
    .replaceAll("valid_from", "po.valid_from");
  const visibilitySql = rankedPriceVisibilitySql()
    .replaceAll("last_verified_at", "po.last_verified_at")
    .replaceAll("observed_at", "po.observed_at")
    .replaceAll("valid_through", "po.valid_through");
  const result = await pool.query<{ ingredient_id: string; name: string }>(
    `
      select distinct on (po.ingredient_id)
        po.ingredient_id,
        i.name
      from price_observations po
      join ingredients i on i.id = po.ingredient_id
      join stores s on s.id = po.store_id
      where po.source_name like '%-weekly-ad-scrape'
        and s.id = any($2::text[])
        and po.sale_label is not null
        and ${windowSql}
        and ${visibilitySql}
        and coalesce(po.confidence_score, 0) >= $1
      order by po.ingredient_id, po.observed_at desc
    `,
    [MIN_WEEKLY_AD_MATCH_CONFIDENCE, inScopeStoreIds],
  );

  return result.rows.map((row) => ({
    ingredientId: row.ingredient_id,
    ingredientName: row.name,
  }));
}

/** Ingredient IDs with an active weekly-ad sale label (for ranking eligibility). */
export async function getCurrentSaleIngredientIdSet(): Promise<Set<string>> {
  const rows = await getOnSaleCatalogIngredientIds();
  return new Set(rows.map((row) => row.ingredientId));
}
