import { getDbPool } from "@/lib/db";
import { pointInZcta } from "@/lib/geo/zcta-boundary";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";
import { logServerError } from "@/lib/server-log";

const ZIP5 = /^\d{5}$/;
const ZIP5_OR_PLUS4 = /^\d{5}(-\d{4})?$/;
const DEFAULT_MAX_PRICED_DROP_SHARE = 0.2;

export type StoreScopeInput = {
  id?: string;
  postalCode?: string | null;
  latitude?: number | string | null;
  longitude?: number | string | null;
};

export type ActiveZipScopeSnapshot =
  | {
      ok: true;
      zipCodes: ReadonlySet<string>;
      outlines?: ReadonlyMap<string, GeoJsonGeometry | null>;
      missingOutlineZipCodes?: readonly string[];
      guardKeepStoreIds?: ReadonlySet<string>;
    }
  | { ok: false; reason: string };

export type StoreScopeDecision = {
  inScope: boolean;
  reason: string;
};

export type StoreScopeDropReason =
  | "zip_plus4"
  | "no postal"
  | "other ZIP"
  | "no outline"
  | "missing coordinates"
  | "invalid postal";

export type LoadActiveZipScopeOptions = {
  job?: string;
  persistGuard?: boolean;
};

function finiteCoordinate(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isGeometry(value: unknown): value is GeoJsonGeometry {
  if (!value || typeof value !== "object") {
    return false;
  }
  const type = (value as { type?: unknown }).type;
  const coordinates = (value as { coordinates?: unknown }).coordinates;
  return (
    (type === "Polygon" || type === "MultiPolygon") && Array.isArray(coordinates)
  );
}

function postalCodeState(
  postalCode: string | null | undefined,
): { kind: "missing" } | { kind: "invalid" } | { kind: "zip"; zip5: string; zipPlus4: boolean } {
  const zip = postalCode?.trim() ?? "";
  if (!zip) {
    return { kind: "missing" };
  }
  if (!ZIP5_OR_PLUS4.test(zip)) {
    return { kind: "invalid" };
  }
  return { kind: "zip", zip5: zip.slice(0, 5), zipPlus4: zip.length > 5 };
}

export function normalizeStorePostalCode(
  postalCode: string | null | undefined,
): string | null {
  const state = postalCodeState(postalCode);
  return state.kind === "zip" ? state.zip5 : null;
}

function outlinesFromSnapshot(
  snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }>,
): ReadonlyMap<string, GeoJsonGeometry | null> {
  return snapshot.outlines ?? new Map();
}

function missingOutlinesFromSnapshot(
  snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }>,
): readonly string[] {
  if (snapshot.missingOutlineZipCodes && snapshot.missingOutlineZipCodes.length > 0) {
    return snapshot.missingOutlineZipCodes;
  }
  const outlines = outlinesFromSnapshot(snapshot);
  if (outlines.size === 0) {
    return snapshot.missingOutlineZipCodes ?? [];
  }
  return [...snapshot.zipCodes].filter((zip) => !outlines.get(zip));
}

function guardKeepFromSnapshot(
  snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }>,
): ReadonlySet<string> {
  return snapshot.guardKeepStoreIds ?? new Set();
}

function zipFromSavedOutlines(
  store: StoreScopeInput,
  snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }>,
): { zip5: string | null; blockedByMissingOutline: boolean } {
  const latitude = finiteCoordinate(store.latitude);
  const longitude = finiteCoordinate(store.longitude);
  if (latitude === null || longitude === null) {
    return { zip5: null, blockedByMissingOutline: false };
  }
  const outlines = outlinesFromSnapshot(snapshot);
  for (const zip5 of snapshot.zipCodes) {
    const geometry = outlines.get(zip5) ?? null;
    if (
      zipOutlineContainsPoint({
        latitude,
        longitude,
        geometry,
      })
    ) {
      return { zip5, blockedByMissingOutline: false };
    }
  }
  return {
    zip5: null,
    blockedByMissingOutline: missingOutlinesFromSnapshot(snapshot).length > 0,
  };
}

/**
 * One rule for "this store is in an active ZIP".
 * Active ZIP membership only. No radius, no outline widening, no chain or state exception.
 * ZIP+4 compares the first 5 digits. A blank postal code falls back to the saved
 * outline of an active ZIP. A missing outline is not a silent drop.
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
  const storeId = store.id?.trim() ?? "";
  if (storeId && guardKeepFromSnapshot(snapshot).has(storeId)) {
    return {
      inScope: true,
      reason: "mass-drop guard kept a recently priced store",
    };
  }
  if (
    finiteCoordinate(store.latitude) === null ||
    finiteCoordinate(store.longitude) === null
  ) {
    return { inScope: false, reason: "missing coordinates" };
  }
  const postal = postalCodeState(store.postalCode);
  if (postal.kind === "invalid") {
    return { inScope: false, reason: "missing postal code" };
  }
  if (postal.kind === "zip") {
    if (!snapshot.zipCodes.has(postal.zip5)) {
      return {
        inScope: false,
        reason: `postal code ${postal.zip5} is not an active ZIP`,
      };
    }
    return { inScope: true, reason: `postal code ${postal.zip5} is an active ZIP` };
  }
  const lookup = zipFromSavedOutlines(store, snapshot);
  if (lookup.zip5) {
    return {
      inScope: true,
      reason: `saved outline places this store in active ZIP ${lookup.zip5}`,
    };
  }
  if (lookup.blockedByMissingOutline) {
    return {
      inScope: true,
      reason: "saved outline missing for an active ZIP; store was not dropped",
    };
  }
  return { inScope: false, reason: "missing postal code" };
}

export function classifyStoreActiveZipDrop(
  store: StoreScopeInput,
  snapshot: ActiveZipScopeSnapshot,
): StoreScopeDropReason | null {
  const decision = decideStoreActiveZipScope(store, snapshot);
  if (decision.inScope) {
    return null;
  }
  if (
    finiteCoordinate(store.latitude) === null ||
    finiteCoordinate(store.longitude) === null
  ) {
    return "missing coordinates";
  }
  const postal = postalCodeState(store.postalCode);
  if (postal.kind === "invalid") {
    return "invalid postal";
  }
  if (postal.kind === "zip") {
    return postal.zipPlus4 ? "zip_plus4" : "other ZIP";
  }
  if (snapshot.ok && missingOutlinesFromSnapshot(snapshot).length > 0) {
    return "no outline";
  }
  return "no postal";
}

export function storeIsInActiveZipScope(
  store: StoreScopeInput,
  snapshot: ActiveZipScopeSnapshot,
): boolean {
  return decideStoreActiveZipScope(store, snapshot).inScope;
}

export function resolveStoreActiveZip(
  store: StoreScopeInput,
  snapshot: ActiveZipScopeSnapshot,
): string | null {
  if (!snapshot.ok) {
    return null;
  }
  const postal = postalCodeState(store.postalCode);
  if (postal.kind === "zip") {
    return snapshot.zipCodes.has(postal.zip5) ? postal.zip5 : postal.zip5;
  }
  if (postal.kind === "missing") {
    return zipFromSavedOutlines(store, snapshot).zip5;
  }
  return null;
}

/** True when the shared rule puts this store in `zip5`. ZIP+4 uses the first 5 digits. */
export function storeBelongsToActiveZip(
  store: StoreScopeInput,
  zip5: string,
  snapshot: ActiveZipScopeSnapshot,
): boolean {
  if (!decideStoreActiveZipScope(store, snapshot).inScope) {
    return false;
  }
  return resolveStoreActiveZip(store, snapshot) === zip5;
}

/**
 * SQL form of the postal-code half of the same rule, for price and freshness counts.
 * ZIP+4 compares the first 5 digits. Hidden rows stay out until restore clears the stamp.
 * A blank postal code is not decided here: those rows use the saved-outline lookup
 * in `loadInScopeStoreIds`.
 */
export const STORE_IN_ACTIVE_ZIP_SCOPE_SQL = `
  stores.out_of_scope_at is null
  and stores.latitude is not null
  and stores.longitude is not null
  and btrim(coalesce(stores.postal_code, '')) ~ '^\\d{5}(-\\d{4})?$'
  and left(btrim(stores.postal_code), 5) in (
    select zip_code from active_markets where status = 'active'
  )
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

async function loadSavedOutlines(
  pool: Pick<ReturnType<typeof getDbPool>, "query">,
  zipCodes: readonly string[],
): Promise<{
  outlines: Map<string, GeoJsonGeometry | null>;
  missingOutlineZipCodes: string[];
}> {
  const outlines = new Map<string, GeoJsonGeometry | null>();
  const missingOutlineZipCodes: string[] = [];
  if (zipCodes.length === 0) {
    return { outlines, missingOutlineZipCodes };
  }
  const result = await pool.query<{
    zip_code: string;
    zcta_geojson: unknown;
  }>(
    `
      select zip_code, zcta_geojson
      from zip_geocode_cache
      where zip_code = any($1::text[])
    `,
    [zipCodes],
  );
  const byZip = new Map(
    result.rows.flatMap((row) => {
      const zip = row.zip_code?.trim() ?? "";
      return zip ? [[zip, row.zcta_geojson] as const] : [];
    }),
  );
  for (const zip of zipCodes) {
    const geometry = byZip.get(zip);
    if (isGeometry(geometry)) {
      outlines.set(zip, geometry);
    } else {
      outlines.set(zip, null);
      missingOutlineZipCodes.push(zip);
    }
  }
  return { outlines, missingOutlineZipCodes };
}

async function loadMaxPricedDropShare(
  pool: Pick<ReturnType<typeof getDbPool>, "query">,
): Promise<number> {
  try {
    const result = await pool.query<{ max_priced_drop_share: string | number }>(
      `
        select max_priced_drop_share
        from active_zip_scope_settings
        where id = 'default'
      `,
    );
    const parsed = Number(result.rows[0]?.max_priced_drop_share);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1) {
      return parsed;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/active_zip_scope_settings/i.test(message)) {
      logServerError("active-zip-scope.loadMaxPricedDropShare", error);
    }
  }
  return DEFAULT_MAX_PRICED_DROP_SHARE;
}

async function applyMassDropGuard(input: {
  pool: Pick<ReturnType<typeof getDbPool>, "query">;
  snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }>;
  job: string;
  persistGuard: boolean;
}): Promise<ReadonlySet<string>> {
  const priced = await input.pool.query<{
    id: string;
    postal_code: string | null;
    latitude: string | number | null;
    longitude: string | number | null;
  }>(
    `
      select stores.id, stores.postal_code, stores.latitude, stores.longitude
      from stores
      where exists (
        select 1
        from price_observations
        where price_observations.store_id = stores.id
          and coalesce(
            price_observations.last_verified_at,
            price_observations.observed_at
          ) >= now() - interval '2 days'
      )
    `,
  );
  const dropIds: string[] = [];
  for (const row of priced.rows) {
    const decision = decideStoreActiveZipScope(
      {
        id: row.id,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
      },
      input.snapshot,
    );
    if (!row.id) {
      continue;
    }
    if (!decision.inScope) {
      dropIds.push(row.id);
    }
  }
  const pricedCount = priced.rows.length;
  const dropCount = dropIds.length;
  if (pricedCount === 0 || dropCount === 0) {
    return new Set();
  }
  const share = dropCount / pricedCount;
  const maxShare = await loadMaxPricedDropShare(input.pool);
  if (share <= maxShare) {
    return new Set();
  }
  console.info(
    `[active-zip-scope:${input.job}] mass-drop guard kept ${dropCount} of ${pricedCount} stores priced in the last 2 days (${(share * 100).toFixed(1)}% > ${(maxShare * 100).toFixed(1)}%).`,
  );
  if (input.persistGuard) {
    try {
      await input.pool.query(
        `
          insert into active_zip_scope_guard_events (
            job_name, priced_store_count, drop_store_count, drop_share, max_priced_drop_share
          )
          values ($1, $2, $3, $4, $5)
        `,
        [input.job, pricedCount, dropCount, share, maxShare],
      );
    } catch (error) {
      logServerError("active-zip-scope.persistMassDropGuard", error);
    }
  }
  return new Set(dropIds);
}

export async function loadActiveZipScopeSnapshot(
  pool: Pick<ReturnType<typeof getDbPool>, "query"> | undefined = getDbPool(),
  options: LoadActiveZipScopeOptions = {},
): Promise<ActiveZipScopeSnapshot> {
  const db = pool ?? getDbPool();
  try {
    const result = await db.query<{ zip_code: string }>(
      `
        select zip_code
        from active_markets
        where status = 'active'
        order by priority asc, zip_code asc
      `,
    );
    const zipCodes = result.rows
      .map((row) => row.zip_code?.trim() ?? "")
      .filter((zip) => ZIP5.test(zip));
    const { outlines, missingOutlineZipCodes } = await loadSavedOutlines(
      db,
      zipCodes,
    );
    const snapshot: Extract<ActiveZipScopeSnapshot, { ok: true }> = {
      ok: true,
      zipCodes: new Set(zipCodes),
      outlines,
      missingOutlineZipCodes,
      guardKeepStoreIds: new Set(),
    };
    const job = options.job?.trim() || "active-zip-scope";
    const guardKeepStoreIds = await applyMassDropGuard({
      pool: db,
      snapshot,
      job,
      persistGuard: options.persistGuard === true,
    });
    return { ...snapshot, guardKeepStoreIds };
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
  console.debug(`[active-zip-scope:${surface}] ${id} out of scope: ${decision.reason}`);
}

export function summarizeOutOfScopeReasons(
  decisions: readonly StoreScopeDecision[],
): { total: number; missingPostal: number; otherZip: number } {
  let missingPostal = 0;
  let otherZip = 0;
  for (const decision of decisions) {
    if (decision.inScope) {
      continue;
    }
    if (
      decision.reason === "missing postal code" ||
      decision.reason.startsWith("no saved outline")
    ) {
      missingPostal += 1;
    } else if (decision.reason.includes("is not an active ZIP")) {
      otherZip += 1;
    }
  }
  return {
    total: decisions.filter((decision) => !decision.inScope).length,
    missingPostal,
    otherZip,
  };
}

export function logOutOfScopeSummary(
  surface: string,
  decisions: readonly StoreScopeDecision[],
): void {
  const summary = summarizeOutOfScopeReasons(decisions);
  if (summary.total === 0) {
    return;
  }
  console.info(
    `[active-zip-scope:${surface}] out of scope: ${summary.total} (missing postal code ${summary.missingPostal}, other ZIP ${summary.otherZip})`,
  );
}

export function filterStoresInActiveZipScope<T extends StoreScopeInput>(
  stores: readonly T[],
  snapshot: ActiveZipScopeSnapshot,
  surface: string,
): T[] {
  const kept: T[] = [];
  const dropped: StoreScopeDecision[] = [];
  for (const store of stores) {
    const decision = decideStoreActiveZipScope(store, snapshot);
    if (decision.inScope) {
      kept.push(store);
      continue;
    }
    dropped.push(decision);
    logOutOfScopeStore(surface, store, decision);
  }
  logOutOfScopeSummary(surface, dropped);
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
  const pool = getDbPool();
  const hidden = await pool.query<{
    id: string;
    postal_code: string | null;
    latitude: string | number | null;
    longitude: string | number | null;
  }>(
    `
      select id, postal_code, latitude, longitude
      from stores
      where out_of_scope_at is not null
    `,
  );
  const restoreIds = hidden.rows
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
    .map((row) => row.id);
  if (restoreIds.length === 0) {
    return 0;
  }
  const result = await pool.query(
    `
      update stores
      set out_of_scope_at = null
      where id = any($1::text[])
        and out_of_scope_at is not null
    `,
    [restoreIds],
  );
  return result.rowCount ?? 0;
}

export async function loadInScopeStoreIds(
  job = "sql-scope",
): Promise<string[]> {
  const snapshot = await loadActiveZipScopeSnapshot(getDbPool(), { job });
  if (snapshot.ok) {
    await restoreStoresWhoseZipBecameActive(snapshot).catch((error) => {
      logServerError("active-zip-scope.restoreStoresWhoseZipBecameActive", error);
    });
  }
  const stores = await getDbPool().query<{
    id: string;
    postal_code: string | null;
    latitude: string | number | null;
    longitude: string | number | null;
    out_of_scope_at: Date | string | null;
  }>(
    `
      select id, postal_code, latitude, longitude, out_of_scope_at
      from stores
    `,
  );
  return stores.rows
    .filter((row) => {
      if (row.out_of_scope_at) {
        return false;
      }
      return decideStoreActiveZipScope(
        {
          id: row.id,
          postalCode: row.postal_code,
          latitude: row.latitude,
          longitude: row.longitude,
        },
        snapshot,
      ).inScope;
    })
    .map((row) => row.id);
}

/**
 * Stamp a blank postal code from the saved outline. Never overwrites a
 * non-null postal code. Does not fetch a live outline.
 */
export async function stampNullPostalCodesFromSavedOutlines(): Promise<number> {
  const snapshot = await loadActiveZipScopeSnapshot(getDbPool(), {
    job: "stamp-null-postal",
  });
  if (!snapshot.ok) {
    return 0;
  }
  const pool = getDbPool();
  const rows = await pool.query<{
    id: string;
    postal_code: string | null;
    latitude: string | number | null;
    longitude: string | number | null;
  }>(
    `
      select id, postal_code, latitude, longitude
      from stores
      where postal_code is null
         or btrim(postal_code) = ''
    `,
  );
  let stamped = 0;
  for (const row of rows.rows) {
    const zip5 = resolveStoreActiveZip(
      {
        id: row.id,
        postalCode: row.postal_code,
        latitude: row.latitude,
        longitude: row.longitude,
      },
      snapshot,
    );
    if (!zip5 || !snapshot.zipCodes.has(zip5)) {
      continue;
    }
    const result = await pool.query(
      `
        update stores
        set postal_code = $2
        where id = $1
          and (postal_code is null or btrim(postal_code) = '')
      `,
      [row.id, zip5],
    );
    stamped += result.rowCount ?? 0;
  }
  return stamped;
}

export async function loadInScopeCatalogFilter(): Promise<{
  snapshot: ActiveZipScopeSnapshot;
  keep: (store: StoreScopeInput) => boolean;
}> {
  const snapshot = await loadActiveZipScopeSnapshot(getDbPool(), {
    job: "catalog-read",
  });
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

export async function loadMissingActiveZipOutlines(): Promise<string[]> {
  const snapshot = await loadActiveZipScopeSnapshot(getDbPool(), {
    job: "morning-outline-check",
  });
  return snapshot.ok ? [...(snapshot.missingOutlineZipCodes ?? [])] : [];
}

export async function loadRecentMassDropGuardEvents(): Promise<
  Array<{
    jobName: string;
    pricedStoreCount: number;
    dropStoreCount: number;
  }>
> {
  try {
    const result = await getDbPool().query<{
      job_name: string;
      priced_store_count: number;
      drop_store_count: number;
    }>(
      `
        select distinct on (job_name)
          job_name, priced_store_count, drop_store_count
        from active_zip_scope_guard_events
        where created_at >= now() - interval '1 day'
        order by job_name, created_at desc
      `,
    );
    return result.rows.map((row) => ({
      jobName: row.job_name,
      pricedStoreCount: Number(row.priced_store_count),
      dropStoreCount: Number(row.drop_store_count),
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/active_zip_scope_guard_events/i.test(message)) {
      logServerError("active-zip-scope.loadRecentMassDropGuardEvents", error);
    }
    return [];
  }
}
