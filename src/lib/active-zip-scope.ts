import { getDbPool } from "@/lib/db";
import { pointInZcta } from "@/lib/geo/zcta-boundary";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import { logServerError } from "@/lib/server-log";

const ZIP5 = /^\d{5}$/;

export type StoreScopeInput = {
  id?: string;
  postalCode?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
};

export type ActiveZipScopeSnapshot =
  | { ok: true; zipCodes: ReadonlySet<string> }
  | { ok: false; reason: string };

export type StoreScopeDecision = {
  inScope: boolean;
  reason: string;
};

function finiteCoordinate(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeStorePostalCode(
  postalCode: string | null | undefined,
): string | null {
  const zip = postalCode?.trim() ?? "";
  return ZIP5.test(zip) ? zip : null;
}

/**
 * One rule for "this store is in an active ZIP".
 * Active ZIP membership only. No radius, no outline widening, no chain or state exception.
 * Missing postal code, missing coordinates, or a failed active_markets read is out of scope.
 */
export function decideStoreActiveZipScope(
  store: StoreScopeInput,
  snapshot: ActiveZipScopeSnapshot,
): StoreScopeDecision {
  if (!snapshot.ok) {
    return {
      inScope: false,
      reason: `active ZIP lookup failed (${snapshot.reason})`,
    };
  }
  const postalCode = normalizeStorePostalCode(store.postalCode);
  if (!postalCode) {
    return { inScope: false, reason: "missing postal code" };
  }
  if (
    finiteCoordinate(store.latitude) === null ||
    finiteCoordinate(store.longitude) === null
  ) {
    return { inScope: false, reason: "missing coordinates" };
  }
  if (!snapshot.zipCodes.has(postalCode)) {
    return {
      inScope: false,
      reason: `postal code ${postalCode} is not an active ZIP`,
    };
  }
  return { inScope: true, reason: `postal code ${postalCode} is an active ZIP` };
}

export function storeIsInActiveZipScope(
  store: StoreScopeInput,
  snapshot: ActiveZipScopeSnapshot,
): boolean {
  return decideStoreActiveZipScope(store, snapshot).inScope;
}

/**
 * SQL form of the same rule, for price and freshness counts.
 * Hidden rows stay out until restore clears the stamp.
 */
export const STORE_IN_ACTIVE_ZIP_SCOPE_SQL = `
  stores.out_of_scope_at is null
  and stores.postal_code in (
    select zip_code from active_markets where status = 'active'
  )
  and stores.latitude is not null
  and stores.longitude is not null
`;

/** ZIP lookup for a pin that has no postal code. Missing outline is a failed lookup. */
export function zipOutlineContainsPoint(input: {
  latitude: number;
  longitude: number;
  geometry: GeoJsonGeometry | null;
}): boolean {
  if (!input.geometry) {
    return false;
  }
  return pointInZcta(input.geometry, input.latitude, input.longitude);
}

export async function loadActiveZipScopeSnapshot(
  pool: Pick<ReturnType<typeof getDbPool>, "query"> = getDbPool(),
): Promise<ActiveZipScopeSnapshot> {
  try {
    const result = await pool.query<{ zip_code: string }>(
      `
        select zip_code
        from active_markets
        where status = 'active'
        order by priority asc, zip_code asc
      `,
    );
    const zipCodes = result.rows
      .map((row) => row.zip_code.trim())
      .filter((zip) => ZIP5.test(zip));
    return { ok: true, zipCodes: new Set(zipCodes) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logServerError("active-zip-scope.loadActiveZipScopeSnapshot", error);
    return { ok: false, reason };
  }
}

export function logOutOfScopeStore(
  surface: string,
  store: StoreScopeInput,
  decision: StoreScopeDecision,
): void {
  if (decision.inScope) {
    return;
  }
  const id = store.id?.trim() || "(no id)";
  console.info(`[active-zip-scope:${surface}] ${id} out of scope: ${decision.reason}`);
}

export function filterStoresInActiveZipScope<T extends StoreScopeInput>(
  stores: readonly T[],
  snapshot: ActiveZipScopeSnapshot,
  surface: string,
): T[] {
  const kept: T[] = [];
  for (const store of stores) {
    const decision = decideStoreActiveZipScope(store, snapshot);
    if (decision.inScope) {
      kept.push(store);
      continue;
    }
    logOutOfScopeStore(surface, store, decision);
  }
  return kept;
}

/**
 * Hidden out-of-scope rows come back by rule when their ZIP is active again.
 * The hide stamp is cleared only for stores that are in scope now.
 */
export async function restoreStoresWhoseZipBecameActive(
  snapshot: ActiveZipScopeSnapshot,
): Promise<number> {
  if (!snapshot.ok || snapshot.zipCodes.size === 0) {
    return 0;
  }
  const result = await getDbPool().query(
    `
      update stores
      set out_of_scope_at = null
      where out_of_scope_at is not null
        and postal_code = any($1::text[])
        and latitude is not null
        and longitude is not null
    `,
    [[...snapshot.zipCodes]],
  );
  return result.rowCount ?? 0;
}

export async function loadInScopeCatalogFilter(): Promise<{
  snapshot: ActiveZipScopeSnapshot;
  keep: (store: StoreScopeInput) => boolean;
}> {
  const snapshot = await loadActiveZipScopeSnapshot();
  if (snapshot.ok) {
    await restoreStoresWhoseZipBecameActive(snapshot).catch((error) => {
      logServerError("active-zip-scope.restoreStoresWhoseZipBecameActive", error);
    });
  }
  return {
    snapshot,
    keep: (store) => storeIsInActiveZipScope(store, snapshot),
  };
}
