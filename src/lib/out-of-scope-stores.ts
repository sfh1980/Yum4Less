import type { PoolClient } from "pg";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  type ActiveZipScopeSnapshot,
} from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";
import { getDistanceMiles } from "@/lib/geo-distance";
import { isOsmGroceryCatalogId } from "@/lib/grocery-file-same-chain-merge";

export type OutOfScopeDecision = "HIDE" | "DELETE";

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

const USABLE_SOURCE_ID = /^(?:kroger|publix|aldi|target|walmart|harris-teeter)-/i;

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
}): { decision: OutOfScopeDecision; reason: string } {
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

export async function planOutOfScopeStores(): Promise<OutOfScopeStorePlan[]> {
  const snapshot = await loadActiveZipScopeSnapshot(undefined, {
    job: "out-of-scope-cleanup",
    persistGuard: true,
  });
  if (!snapshot.ok) {
    throw new Error(`Cannot plan out-of-scope stores: ${snapshot.reason}`);
  }
  const pool = getDbPool();
  const [stores, markets] = await Promise.all([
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
  for (const row of stores.rows) {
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
    plans.push({
      id: row.id,
      name: row.name,
      chain: chainFromStoreId(row.id, row.source_name),
      postalCode: row.postal_code?.trim() || null,
      nearestActiveZip: nearestActiveZip(
        { latitude: Number(row.latitude), longitude: Number(row.longitude) },
        marketPins,
      ),
      decision: action.decision,
      reason: `${action.reason}; ${decision.reason}`,
      priceRows: Number(row.price_rows) || 0,
      foreignKeyRefs: `price_observations=${row.price_rows}; store_identities=${row.identity_refs}; store_identity_aliases=${row.alias_refs}`,
    });
  }
  return plans;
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
  return [
    plan.decision,
    plan.id,
    plan.name,
    plan.chain,
    plan.postalCode ?? "(no postal code)",
    `nearest active ZIP ${plan.nearestActiveZip ?? "(none)"}`,
    plan.reason,
    `price rows ${plan.priceRows}`,
    plan.foreignKeyRefs,
  ].join(" | ");
}

export async function applyOutOfScopeStorePlan(
  plans: readonly OutOfScopeStorePlan[],
): Promise<void> {
  const client = await getDbPool().connect();
  try {
    await client.query("begin");
    for (const plan of plans) {
      if (plan.decision === "HIDE") {
        await hideStore(client, plan.id);
        continue;
      }
      await deleteStoreIfSafe(client, plan);
    }
    await client.query("commit");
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
): Promise<void> {
  const prices = await client.query<{ n: number }>(
    `select count(*)::int as n from price_observations where store_id = $1`,
    [plan.id],
  );
  if ((prices.rows[0]?.n ?? 0) > 0) {
    throw new Error(
      `Refusing to delete ${plan.id}: ${prices.rows[0]?.n} price row(s) are still on that store. Prices are never moved or duplicated.`,
    );
  }
  const identities = await client.query<{ n: number }>(
    `select count(*)::int as n from store_identities where canonical_store_id = $1`,
    [plan.id],
  );
  if ((identities.rows[0]?.n ?? 0) > 0) {
    throw new Error(
      `Refusing to delete ${plan.id}: store_identities still points at it.`,
    );
  }
  await client.query(`delete from store_identity_aliases where store_id = $1`, [
    plan.id,
  ]);
  await client.query(`delete from stores where id = $1`, [plan.id]);
}

export type { ActiveZipScopeSnapshot };
