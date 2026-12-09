import type { PoolClient } from "pg";
import { getDbPool } from "@/lib/db";
import {
  findGroceryFileDuplicatePairs,
  groceryMergeChainsFromRegistry,
  isOsmGroceryCatalogId,
  type GroceryFileDuplicatePair,
  type GroceryMergeStore,
} from "@/lib/grocery-file-same-chain-merge";
import { osmCatalogStoreStays } from "@/lib/osm-catalog-admission";
import { listChainRegistry } from "@/lib/owner/store-coverage-repository";

/**
 * One-time cleanup for grocery-file duplicates already saved in `stores`.
 *
 * Price rows on the duplicate are the cluster copy of the keeper's flyer.
 * A row the keeper already has is deleted. The match is ingredient, source name,
 * and source record with that row's own "<store id>:" prefix removed. The night
 * writes that prefix in weekly-ad-offer-sync and discovered-chain-flyer
 * (`storeId:ingredientId:productName`). A row the keeper does not have is moved,
 * and a prefixed record id is rewritten to the keeper's id so the next ingest
 * updates that row.
 * Deleting the duplicate store then cascades nothing that was already moved.
 * This script does not add a migration and does not call a retailer.
 */
export type GroceryFileCleanupPair = GroceryFileDuplicatePair & {
  keeperPriceCount: number;
  dropPriceCount: number;
  copiesToDelete: number;
  rowsToMove: number;
};

export type StaleOsmCatalogRow = {
  id: string;
  name: string;
  shopTag: string | null;
};

type StoreCleanupRow = {
  id: string;
  name: string;
  latitude: string;
  longitude: string;
  source_name: string | null;
  created_at: Date | null;
  identity_sources: string[] | null;
};

/**
 * The nightly write prefixes source_record_id with the store id. Strip only
 * that row's id. Any other leading text stays, so an unprefixed id still matches
 * an unprefixed id.
 */
function recordTailSql(rowAlias: string, storeParam: string): string {
  return `
    case
      when left(coalesce(${rowAlias}.source_record_id, ''), char_length(${storeParam}::text) + 1)
        = ${storeParam}::text || ':'
      then substring(${rowAlias}.source_record_id from char_length(${storeParam}::text) + 2)
      else coalesce(${rowAlias}.source_record_id, '')
    end
  `;
}

function samePriceCopySql(): string {
  const keepTail = recordTailSql("keep_row", "$1");
  const dropTail = recordTailSql("drop_row", "$2");
  return `
    keep_row.ingredient_id = drop_row.ingredient_id
    and coalesce(keep_row.source_name, '') = coalesce(drop_row.source_name, '')
    and ${keepTail} = ${dropTail}
  `;
}

export function formatGroceryFileCleanupLine(pair: GroceryFileCleanupPair): string {
  const miles = pair.distanceMiles.toFixed(2);
  const prices =
    pair.dropPriceCount === 0
      ? "prices: none on the duplicate"
      : `prices: delete ${pair.copiesToDelete} cluster-copy row(s), move ${pair.rowsToMove} row(s) the keeper does not have`;
  return `keep ${pair.keepId} (${pair.keepName}) drop ${pair.dropId} (${pair.dropName}) ${pair.chainId} ${miles} mi; ${prices}`;
}

export async function listGroceryFileCleanupPairs(): Promise<GroceryFileCleanupPair[]> {
  const pool = getDbPool();
  const [stores, registry] = await Promise.all([
    pool.query<StoreCleanupRow>(
      `
        select
          stores.id,
          stores.name,
          stores.latitude,
          stores.longitude,
          stores.source_name,
          stores.created_at,
          coalesce(array_agg(distinct aliases.source_system) filter (
            where aliases.source_system is not null
          ), '{}') as identity_sources
        from stores
        left join store_identity_aliases as aliases
          on aliases.store_id = stores.id
        group by stores.id
      `,
    ),
    listChainRegistry(),
  ]);
  const mergedStores: GroceryMergeStore[] = stores.rows.map((row) => ({
    id: row.id,
    name: row.name,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    sourceName: row.source_name,
    identitySourceNames: row.identity_sources ?? [],
    createdAtMs: row.created_at ? row.created_at.getTime() : null,
  }));
  const pairs = findGroceryFileDuplicatePairs(
    mergedStores,
    groceryMergeChainsFromRegistry(registry),
  );
  const detailed: GroceryFileCleanupPair[] = [];
  for (const pair of pairs) {
    detailed.push(await describePairPrices(pair));
  }
  return detailed;
}

async function describePairPrices(
  pair: GroceryFileDuplicatePair,
): Promise<GroceryFileCleanupPair> {
  const result = await getDbPool().query<{
    drop_count: number;
    keeper_count: number;
    copies_to_delete: number;
    rows_to_move: number;
  }>(
    `
      select
        (select count(*)::int from price_observations where store_id = $2) as drop_count,
        (select count(*)::int from price_observations where store_id = $1) as keeper_count,
        (
          select count(*)::int
          from price_observations as drop_row
          where drop_row.store_id = $2
            and exists (
              select 1
              from price_observations as keep_row
              where keep_row.store_id = $1
                and ${samePriceCopySql()}
            )
        ) as copies_to_delete,
        (
          select count(*)::int
          from price_observations as drop_row
          where drop_row.store_id = $2
            and not exists (
              select 1
              from price_observations as keep_row
              where keep_row.store_id = $1
                and ${samePriceCopySql()}
            )
        ) as rows_to_move
    `,
    [pair.keepId, pair.dropId],
  );
  const row = result.rows[0];
  return {
    ...pair,
    keeperPriceCount: Number(row?.keeper_count) || 0,
    dropPriceCount: Number(row?.drop_count) || 0,
    copiesToDelete: Number(row?.copies_to_delete) || 0,
    rowsToMove: Number(row?.rows_to_move) || 0,
  };
}

export async function listStaleOsmCatalogStores(): Promise<StaleOsmCatalogRow[]> {
  const result = await getDbPool().query<{
    id: string;
    name: string;
    shop_tag: string | null;
    grocery_place_open: boolean;
  }>(
    `
      select
        stores.id,
        stores.name,
        places.shop_tag,
        (places.id is not null) as grocery_place_open
      from stores
      left join osm_grocery_places as places
        on places.id = stores.id
       and places.closed_at is null
      where stores.id ~ '^osm-(node|way)-'
      order by stores.id
    `,
  );
  return result.rows
    .filter(
      (row) =>
        isOsmGroceryCatalogId(row.id) &&
        !osmCatalogStoreStays({
          id: row.id,
          name: row.name,
          groceryPlaceOpen: row.grocery_place_open === true,
          shopTag: row.grocery_place_open ? row.shop_tag : null,
        }),
    )
    .map((row) => ({
      id: row.id,
      name: row.name,
      shopTag: row.grocery_place_open ? row.shop_tag : null,
    }));
}

export async function applyGroceryFileCleanup(
  pairs: readonly GroceryFileCleanupPair[],
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }
  const client = await getDbPool().connect();
  try {
    await client.query("begin");
    for (const pair of pairs) {
      await applyOnePair(client, pair);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function applyOnePair(client: PoolClient, pair: GroceryFileCleanupPair): Promise<void> {
  const keeperIdentity = await client.query<{ id: string }>(
    `select id from store_identities where canonical_store_id = $1`,
    [pair.keepId],
  );
  const keeperIdentityId = keeperIdentity.rows[0]?.id;
  if (keeperIdentityId) {
    await client.query(
      `
        update store_identity_aliases
        set
          identity_id = $1,
          store_id = null,
          member_role = 'alias'
        where store_id = $2
      `,
      [keeperIdentityId, pair.dropId],
    );
  }
  await client.query(`delete from store_identity_aliases where store_id = $1`, [pair.dropId]);
  await client.query(`delete from store_identities where id = $1`, [pair.dropId]);
  await client.query(
    `
      update price_observations as drop_row
      set
        store_id = $1,
        source_record_id = case
          when left(coalesce(drop_row.source_record_id, ''), char_length($2::text) + 1)
            = $2::text || ':'
          then $1::text || substring(drop_row.source_record_id from char_length($2::text) + 1)
          else drop_row.source_record_id
        end
      where drop_row.store_id = $2
        and not exists (
          select 1
          from price_observations as keep_row
          where keep_row.store_id = $1
            and ${samePriceCopySql()}
        )
    `,
    [pair.keepId, pair.dropId],
  );
  await client.query(`delete from price_observations where store_id = $1`, [pair.dropId]);
  await client.query(
    `
      update stores
      set source_store_id = $1
      where source_store_id = $2
        and id <> $2
    `,
    [pair.keepId, pair.dropId],
  );
  await client.query(`delete from stores where id = $1`, [pair.dropId]);
}
