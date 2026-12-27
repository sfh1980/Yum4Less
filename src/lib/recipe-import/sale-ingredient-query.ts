import {
  loadActiveZipScopeSnapshot,
  restoreStoresWhoseZipBecameActive,
  STORE_IN_ACTIVE_ZIP_SCOPE_SQL,
} from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";
import { MIN_WEEKLY_AD_MATCH_CONFIDENCE } from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-matching";
import {
  RANKED_PRICE_CACHE_AGE_SQL_FILTER,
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
  const snapshot = await loadActiveZipScopeSnapshot();
  if (snapshot.ok) {
    await restoreStoresWhoseZipBecameActive(snapshot);
  }
  const windowSql = (await rankedPriceWindowSql(pool))
    .replaceAll("last_verified_at", "po.last_verified_at")
    .replaceAll("observed_at", "po.observed_at")
    .replaceAll("valid_through", "po.valid_through")
    .replaceAll("valid_from", "po.valid_from");
  const ageSql = RANKED_PRICE_CACHE_AGE_SQL_FILTER.replaceAll(
    "last_verified_at",
    "po.last_verified_at",
  ).replaceAll("observed_at", "po.observed_at");
  const result = await pool.query<{ ingredient_id: string; name: string }>(
    `
      select distinct on (po.ingredient_id)
        po.ingredient_id,
        i.name
      from price_observations po
      join ingredients i on i.id = po.ingredient_id
      join stores s on s.id = po.store_id
      where po.source_name like '%-weekly-ad-scrape'
        and ${STORE_IN_ACTIVE_ZIP_SCOPE_SQL.replaceAll("stores.", "s.")}
        and po.sale_label is not null
        and ${windowSql}
        and ${ageSql}
        and coalesce(po.confidence_score, 0) >= $1
      order by po.ingredient_id, po.observed_at desc
    `,
    [MIN_WEEKLY_AD_MATCH_CONFIDENCE],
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
