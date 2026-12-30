import type { Pool, PoolClient } from "pg";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  type ActiveZipScopeSnapshot,
} from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";
import { getDistanceMiles } from "@/lib/geo-distance";
import { isOsmGroceryCatalogId } from "@/lib/grocery-file-same-chain-merge";

export type OutOfScopeDecision = "HIDE" | "DELETE" | "BLOCKED";

export type OutOfScopeStorePlan = {
  id: string;
  name: string;
  chain: string;
  postalCode: string | null;
  nearestActiveZip: string | null;
  decision: OutOfScopeDecision;
  reason: string;
  priceRows: number;
  foreignKeyRefs: string;
  identityRowsToRemove: number;
  aliasRowsToRemove: number;
  keptIdentityNotes: string[];
  blockedTable: string | null;
};

export type GuardKeptStore = {
  id: string;
  name: string;
  postalCode: string | null;
};

export type OutOfScopeCleanupPlan = {
  plans: OutOfScopeStorePlan[];
  guardKeptStores: GuardKeptStore[];
};

export type ApplyOutOfScopeStorePlanResult = {
  applied: boolean;
  hidden: number;
  deleted: number;
  skipped: OutOfScopeStorePlan[];
  blocked: OutOfScopeStorePlan[];
};

type StorePlanRow = {
  id: string;
  name: string;
  postal_code: string | null;
  latitude: string | number;
  longitude: string | number;
  source_name: string | null;
  source_store_id: string | null;
  out_of_scope_at: Date | string | null;
  price_rows: number;
  identity_refs: number;
  alias_refs: number;
};

type Queryable = Pool | PoolClient;

type StoreForeignKey = {
  tableName: string;
  columnName: string;
};

type IdentityCleanupPlan = {
  identityRowsToRemove: number;
  aliasRowsToRemove: number;
  keptIdentityNotes: string[];
  identitiesToDelete: string[];
  identitiesToKeep: Array<{
    identityId: string;
    remainingStoreId: string | null;
    rePointCanonical: boolean;
  }>;
};

const USABLE_SOURCE_ID = /^(?:kroger|publix|aldi|target|walmart|harris-teeter)-/i;
const SAFE_SQL_IDENT = /^[a-z_][a-z0-9_]*$/;
const HANDLED_STORE_FK_TABLES = new Set([
  "price_observations",
  "store_identities",
  "store_identity_aliases",
]);

export function chainFromStoreId(id: string, sourceName: string | null): string {
  const prefix = id.split("-")[0]?.trim();
  if (prefix) {
    return prefix;
  }
  return sourceName?.trim() || "unknown";
}

export function storeHasUsableSourceId(input: {
  id: string;
  sourceStoreId: string | null;
}): boolean {
  const sourceId = input.sourceStoreId?.trim() ?? "";
  if (!sourceId) {
    return false;
  }
  if (isOsmGroceryCatalogId(input.id) && sourceId === input.id) {
    return false;
  }
  if (/^\d+$/.test(sourceId)) {
    return true;
  }
  return USABLE_SOURCE_ID.test(input.id) || sourceId !== input.id;
}

export function decideOutOfScopeAction(input: {
  id: string;
  sourceStoreId: string | null;
  duplicateOf: string | null;
}): { decision: "HIDE" | "DELETE"; reason: string } {
  if (input.duplicateOf) {
    return {
      decision: "DELETE",
      reason: `duplicate of ${input.duplicateOf}`,
    };
  }
  if (!storeHasUsableSourceId(input)) {
    return {
      decision: "DELETE",
      reason: "no usable chain store id",
    };
  }
  return {
    decision: "HIDE",
    reason: "usable chain store id; hide until the ZIP is active",
  };
}

function nearestActiveZip(
  store: { latitude: number; longitude: number },
  markets: readonly { zipCode: string; latitude: number | null; longitude: number | null }[],
): string | null {
  let best: { zipCode: string; miles: number } | null = null;
  for (const market of markets) {
    if (market.latitude === null || market.longitude === null) {
      continue;
    }
    const miles = getDistanceMiles(
      store.latitude,
      store.longitude,
      market.latitude,
      market.longitude,
    );
    if (!best || miles < best.miles) {
      best = { zipCode: market.zipCode, miles };
    }
  }
  return best?.zipCode ?? markets[0]?.zipCode ?? null;
}

function quoteSqlIdent(name: string): string {
  if (!SAFE_SQL_IDENT.test(name)) {
    throw new Error(`Refusing unsafe SQL identifier ${name}`);
  }
  return `"${name}"`;
}

export async function listStoreForeignKeys(
  db: Queryable = getDbPool(),
): Promise<StoreForeignKey[]> {
  const result = await db.query<{ table_name: string; column_name: string }>(
    `
      select
        kcu.table_name,
        kcu.column_name
      from information_schema.table_constraints as tc
      join information_schema.key_column_usage as kcu
        on tc.constraint_catalog = kcu.constraint_catalog
       and tc.constraint_schema = kcu.constraint_schema
       and tc.constraint_name = kcu.constraint_name
      join information_schema.referential_constraints as rc
        on tc.constraint_catalog = rc.constraint_catalog
       and tc.constraint_schema = rc.constraint_schema
       and tc.constraint_name = rc.constraint_name
      join information_schema.key_column_usage as ccu
        on rc.unique_constraint_catalog = ccu.constraint_catalog
       and rc.unique_constraint_schema = ccu.constraint_schema
       and rc.unique_constraint_name = ccu.constraint_name
       and ccu.ordinal_position = kcu.position_in_unique_constraint
      where tc.constraint_type = 'FOREIGN KEY'
        and ccu.table_schema = 'public'
        and ccu.table_name = 'stores'
        and ccu.column_name = 'id'
      order by kcu.table_name, kcu.column_name
    `,
  );
  return result.rows.map((row) => ({
    tableName: row.table_name,
    columnName: row.column_name,
  }));
}

async function countForeignKeyRefs(
  db: Queryable,
  tableName: string,
  columnName: string,
  storeId: string,
): Promise<number> {
  const result = await db.query<{ n: number }>(
    `select count(*)::int as n from ${quoteSqlIdent(tableName)} where ${quoteSqlIdent(columnName)} = $1`,
    [storeId],
  );
  return result.rows[0]?.n ?? 0;
}

async function planIdentityCleanup(
  db: Queryable,
  storeId: string,
): Promise<IdentityCleanupPlan> {
  const aliases = await db.query<{ n: number }>(
    `select count(*)::int as n from store_identity_aliases where store_id = $1`,
    [storeId],
  );
  const aliasRowsToRemove = aliases.rows[0]?.n ?? 0;

  const identities = await db.query<{ id: string; canonical_store_id: string }>(
    `
      select id, canonical_store_id
      from store_identities
      where canonical_store_id = $1
         or id in (
           select identity_id
           from store_identity_aliases
           where store_id = $1
         )
      order by id
    `,
    [storeId],
  );

  const identitiesToDelete: string[] = [];
  const identitiesToKeep: IdentityCleanupPlan["identitiesToKeep"] = [];
  const keptIdentityNotes: string[] = [];

  for (const identity of identities.rows) {
    const linked = await db.query<{ store_id: string }>(
      `
        select distinct store_id
        from (
          select canonical_store_id as store_id
          from store_identities
          where id = $1
          union
          select store_id
          from store_identity_aliases
          where identity_id = $1
            and store_id is not null
        ) as linked_stores
        where store_id <> $2
        order by store_id
      `,
      [identity.id, storeId],
    );
    const remainingStoreIds = linked.rows.map((row) => row.store_id);
    if (remainingStoreIds.length === 0) {
      identitiesToDelete.push(identity.id);
      continue;
    }
    const remainingStoreId = remainingStoreIds[0] ?? null;
    const rePointCanonical = identity.canonical_store_id === storeId;
    identitiesToKeep.push({
      identityId: identity.id,
      remainingStoreId,
      rePointCanonical,
    });
    if (rePointCanonical && remainingStoreId) {
      keptIdentityNotes.push(
        `kept identity ${identity.id}; unlinked this store; re-pointed canonical to ${remainingStoreId}`,
      );
    } else {
      keptIdentityNotes.push(
        `kept identity ${identity.id}; unlinked this store`,
      );
    }
  }

  return {
    identityRowsToRemove: identitiesToDelete.length,
    aliasRowsToRemove,
    keptIdentityNotes,
    identitiesToDelete,
    identitiesToKeep,
  };
}

async function inspectDeleteBlock(
  db: Queryable,
  storeId: string,
  foreignKeys: readonly StoreForeignKey[],
): Promise<{ blockedTable: string | null; priceRows: number }> {
  const priceRows = await countForeignKeyRefs(
    db,
    "price_observations",
    "store_id",
    storeId,
  );
  if (priceRows > 0) {
    return { blockedTable: "price_observations", priceRows };
  }

  for (const foreignKey of foreignKeys) {
    if (HANDLED_STORE_FK_TABLES.has(foreignKey.tableName)) {
      continue;
    }
    const refs = await countForeignKeyRefs(
      db,
      foreignKey.tableName,
      foreignKey.columnName,
      storeId,
    );
    if (refs > 0) {
      return { blockedTable: foreignKey.tableName, priceRows };
    }
  }

  return { blockedTable: null, priceRows };
}

export async function planOutOfScopeStores(): Promise<OutOfScopeStorePlan[]> {
  return (await planOutOfScopeCleanup()).plans;
}

export async function planOutOfScopeCleanup(): Promise<OutOfScopeCleanupPlan> {
  const snapshot = await loadActiveZipScopeSnapshot(undefined, {
    job: "out-of-scope-cleanup",
    persistGuard: true,
  });
  if (!snapshot.ok) {
    throw new Error(`Cannot plan out-of-scope stores: ${snapshot.reason}`);
  }
  const pool = getDbPool();
  const [stores, markets, foreignKeys] = await Promise.all([
    pool.query<StorePlanRow>(
      `
        select
          stores.id,
          stores.name,
          stores.postal_code,
          stores.latitude,
          stores.longitude,
          stores.source_name,
          stores.source_store_id,
          stores.out_of_scope_at,
          (select count(*)::int from price_observations where store_id = stores.id) as price_rows,
          (select count(*)::int from store_identities where canonical_store_id = stores.id) as identity_refs,
          (select count(*)::int from store_identity_aliases where store_id = stores.id) as alias_refs
        from stores
        order by stores.id
      `,
    ),
    pool.query<{
      zip_code: string;
      latitude: string | number | null;
      longitude: string | number | null;
    }>(
      `
        select zip_code, latitude, longitude
        from active_markets
        where status = 'active'
        order by zip_code
      `,
    ),
    listStoreForeignKeys(pool),
  ]);

  const marketPins = markets.rows.map((row) => ({
    zipCode: row.zip_code.trim(),
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
  }));

  const inScopeIds = new Set(
    stores.rows
      .filter((row) =>
        decideStoreActiveZipScope(
          {
            id: row.id,
            postalCode: row.postal_code,
            latitude: row.latitude,
            longitude: row.longitude,
          },
          snapshot,
        ).inScope,
      )
      .map((row) => row.id),
  );

  const plans: OutOfScopeStorePlan[] = [];
  const guardKeptStores: GuardKeptStore[] = [];
  const guardKeepIds = snapshot.guardKeepStoreIds ?? new Set<string>();
  for (const row of stores.rows) {
    if (guardKeepIds.has(row.id)) {
      guardKeptStores.push({
        id: row.id,
        name: row.name,
        postalCode: row.postal_code?.trim() || null,
      });
      continue;
    }
    const decision = decideStoreActiveZipScope(
      {
        id: row.id,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
      },
      snapshot,
    );
    if (decision.inScope) {
      continue;
    }
    const duplicateOf = findDuplicateKeeper(row, stores.rows, inScopeIds);
    const action = decideOutOfScopeAction({
      id: row.id,
      sourceStoreId: row.source_store_id,
      duplicateOf,
    });
    const priceRows = Number(row.price_rows) || 0;
    const foreignKeyRefs = `price_observations=${row.price_rows}; store_identities=${row.identity_refs}; store_identity_aliases=${row.alias_refs}`;
    const base = {
      id: row.id,
      name: row.name,
      chain: chainFromStoreId(row.id, row.source_name),
      postalCode: row.postal_code?.trim() || null,
      nearestActiveZip: nearestActiveZip(
        { latitude: Number(row.latitude), longitude: Number(row.longitude) },
        marketPins,
      ),
      reason: `${action.reason}; ${decision.reason}`,
      priceRows,
      foreignKeyRefs,
    };

    if (action.decision === "HIDE") {
      plans.push({
        ...base,
        decision: "HIDE",
        identityRowsToRemove: 0,
        aliasRowsToRemove: 0,
        keptIdentityNotes: [],
        blockedTable: null,
      });
      continue;
    }

    const block = await inspectDeleteBlock(pool, row.id, foreignKeys);
    if (block.blockedTable) {
      plans.push({
        ...base,
        decision: "BLOCKED",
        priceRows: block.priceRows,
        identityRowsToRemove: 0,
        aliasRowsToRemove: 0,
        keptIdentityNotes: [],
        blockedTable: block.blockedTable,
        reason:
          block.blockedTable === "price_observations"
            ? `${base.reason}; refusing delete because ${block.priceRows} price row(s) are still on that store`
            : `${base.reason}; remaining reference in ${block.blockedTable}`,
      });
      continue;
    }

    const identityCleanup = await planIdentityCleanup(pool, row.id);
    plans.push({
      ...base,
      decision: "DELETE",
      identityRowsToRemove: identityCleanup.identityRowsToRemove,
      aliasRowsToRemove: identityCleanup.aliasRowsToRemove,
      keptIdentityNotes: identityCleanup.keptIdentityNotes,
      blockedTable: null,
    });
  }
  return { plans, guardKeptStores };
}

function findDuplicateKeeper(
  row: StorePlanRow,
  all: readonly StorePlanRow[],
  inScopeIds: ReadonlySet<string>,
): string | null {
  const sourceId = row.source_store_id?.trim() ?? "";
  if (!sourceId) {
    return null;
  }
  const keeper = all.find(
    (other) =>
      other.id !== row.id &&
      (other.source_store_id?.trim() ?? "") === sourceId &&
      (inScopeIds.has(other.id) || other.id < row.id),
  );
  return keeper?.id ?? null;
}

export function formatOutOfScopeStoreLine(plan: OutOfScopeStorePlan): string {
  const parts = [
    plan.decision,
    plan.id,
    plan.name,
    plan.chain,
    plan.postalCode ?? "(no postal code)",
    `nearest active ZIP ${plan.nearestActiveZip ?? "(none)"}`,
    plan.reason,
    `price rows ${plan.priceRows}`,
    plan.foreignKeyRefs,
  ];
  if (plan.decision === "BLOCKED" && plan.blockedTable) {
    parts.push(`BLOCKED: ${plan.blockedTable}`);
  }
  if (plan.decision === "DELETE") {
    parts.push(
      `will also remove ${plan.identityRowsToRemove} identity rows / ${plan.aliasRowsToRemove} alias rows`,
    );
    parts.push(...plan.keptIdentityNotes);
  }
  return parts.join(" | ");
}

export function summarizeOutOfScopePlans(plans: readonly OutOfScopeStorePlan[]): {
  hide: number;
  delete: number;
  blocked: number;
} {
  return {
    hide: plans.filter((plan) => plan.decision === "HIDE").length,
    delete: plans.filter((plan) => plan.decision === "DELETE").length,
    blocked: plans.filter((plan) => plan.decision === "BLOCKED").length,
  };
}

export function formatOutOfScopeSummary(
  plans: readonly OutOfScopeStorePlan[],
  guardKeptCount = 0,
): string {
  const summary = summarizeOutOfScopePlans(plans);
  const counts = `HIDE ${summary.hide} / DELETE ${summary.delete} / BLOCKED ${summary.blocked}`;
  if (guardKeptCount > 0) {
    return `${counts}; mass-drop guard kept ${guardKeptCount} stores; not planned`;
  }
  return counts;
}

export function formatGuardKeptStoreLine(store: GuardKeptStore): string {
  return [
    "KEPT",
    store.id,
    store.name,
    store.postalCode ?? "(no postal code)",
    "mass-drop guard kept this store; not planned",
  ].join(" | ");
}

export async function applyOutOfScopeStorePlan(
  plans: readonly OutOfScopeStorePlan[],
  options: { skipBlocked?: boolean } = {},
): Promise<ApplyOutOfScopeStorePlanResult> {
  const blocked = plans.filter((plan) => plan.decision === "BLOCKED");
  if (blocked.length > 0 && !options.skipBlocked) {
    return {
      applied: false,
      hidden: 0,
      deleted: 0,
      skipped: [],
      blocked,
    };
  }

  const skipped = options.skipBlocked ? blocked : [];
  const writable = plans.filter((plan) => plan.decision !== "BLOCKED");
  const client = await getDbPool().connect();
  try {
    await client.query("begin");
    const foreignKeys = await listStoreForeignKeys(client);
    let hidden = 0;
    let deleted = 0;
    for (const plan of writable) {
      if (plan.decision === "HIDE") {
        await hideStore(client, plan.id);
        hidden += 1;
        continue;
      }
      await deleteStoreIfSafe(client, plan, foreignKeys);
      deleted += 1;
    }
    await client.query("commit");
    return {
      applied: true,
      hidden,
      deleted,
      skipped,
      blocked,
    };
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function hideStore(client: PoolClient, storeId: string): Promise<void> {
  await client.query(
    `
      update stores
      set out_of_scope_at = coalesce(out_of_scope_at, now())
      where id = $1
    `,
    [storeId],
  );
}

async function deleteStoreIfSafe(
  client: PoolClient,
  plan: OutOfScopeStorePlan,
  foreignKeys: readonly StoreForeignKey[],
): Promise<void> {
  const block = await inspectDeleteBlock(client, plan.id, foreignKeys);
  if (block.blockedTable === "price_observations") {
    throw new Error(
      `Refusing to delete ${plan.id}: ${block.priceRows} price row(s) are still on that store. Prices are never moved or duplicated.`,
    );
  }
  if (block.blockedTable) {
    throw new Error(
      `Refusing to delete ${plan.id}: ${block.blockedTable} still points at it.`,
    );
  }

  const cleanup = await planIdentityCleanup(client, plan.id);
  await client.query(`delete from store_identity_aliases where store_id = $1`, [
    plan.id,
  ]);

  for (const identity of cleanup.identitiesToKeep) {
    if (identity.rePointCanonical && identity.remainingStoreId) {
      await rePointSharedIdentity(
        client,
        identity.identityId,
        identity.remainingStoreId,
      );
    }
  }

  for (const identityId of cleanup.identitiesToDelete) {
    await client.query(`delete from store_identities where id = $1`, [identityId]);
  }

  const remainingIdentities = await client.query<{ n: number }>(
    `select count(*)::int as n from store_identities where canonical_store_id = $1`,
    [plan.id],
  );
  if ((remainingIdentities.rows[0]?.n ?? 0) > 0) {
    throw new Error(
      `Refusing to delete ${plan.id}: store_identities still points at it.`,
    );
  }

  await client.query(`delete from stores where id = $1`, [plan.id]);
}

async function rePointSharedIdentity(
  client: PoolClient,
  identityId: string,
  remainingStoreId: string,
): Promise<void> {
  const existing = await client.query<{ id: string }>(
    `select id from store_identities where id = $1 or canonical_store_id = $2`,
    [remainingStoreId, remainingStoreId],
  );
  if (existing.rows.length > 0) {
    throw new Error(
      `Refusing to re-point identity ${identityId}: ${remainingStoreId} already has an identity.`,
    );
  }

  await client.query(
    `
      insert into store_identities (
        id, canonical_store_id, display_name, kind, city, state,
        latitude, longitude, display_source_name, last_resolved_at
      )
      select
        $2, $2, display_name, kind, city, state,
        latitude, longitude, display_source_name, last_resolved_at
      from store_identities
      where id = $1
    `,
    [identityId, remainingStoreId],
  );
  await client.query(
    `
      update store_identity_aliases
      set
        identity_id = $2,
        member_role = case when store_id = $2 then 'canonical' else 'alias' end
      where identity_id = $1
    `,
    [identityId, remainingStoreId],
  );
  const canonicalAlias = await client.query<{ n: number }>(
    `
      select count(*)::int as n
      from store_identity_aliases
      where identity_id = $1
        and member_role = 'canonical'
    `,
    [remainingStoreId],
  );
  if ((canonicalAlias.rows[0]?.n ?? 0) === 0) {
    await client.query(
      `
        insert into store_identity_aliases (
          identity_id, source_system, external_id, store_id, member_role, link_status, match_method
        )
        values ($1, 'out-of-scope-cleanup', $2, $2, 'canonical', 'confirmed', 'repoint-canonical')
      `,
      [remainingStoreId, remainingStoreId],
    );
  }
  await client.query(`delete from store_identities where id = $1`, [identityId]);
}

export type { ActiveZipScopeSnapshot };
