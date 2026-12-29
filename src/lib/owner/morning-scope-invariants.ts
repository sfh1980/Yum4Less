import { listActiveMarketZipCodes } from "@/lib/active-markets";
import { getDbPool } from "@/lib/db";
import { flyerZipClusterMemberSet } from "@/lib/geo/active-zip-clusters";
import { loadCachedTouchingZips } from "@/lib/geo/zcta-neighbors";
import {
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  loadMissingActiveZipOutlines,
  loadRecentMassDropGuardEvents,
  normalizeStorePostalCode,
} from "@/lib/active-zip-scope";

export type MorningScopeInvariantFacts = {
  outsideActiveZipPricedLastDay: number;
  inScopeZeroRowStores: number;
  missingOutlineZipCodes: string[];
  massDropGuardEvents: Array<{
    jobName: string;
    pricedStoreCount: number;
    dropStoreCount: number;
  }>;
};

export function morningScopeInvariantLines(
  facts: MorningScopeInvariantFacts,
): { lines: string[]; needsAttention: boolean } {
  const outside = facts.outsideActiveZipPricedLastDay;
  const zero = facts.inScopeZeroRowStores;
  const missing = facts.missingOutlineZipCodes ?? [];
  const guardEvents = facts.massDropGuardEvents ?? [];
  const lines = [
    `Stores outside active ZIPs with prices fetched in the last day: ${outside}.`,
    `In-scope stores with 0 rows that aren't parked or waiting for approval: ${zero}.`,
  ];
  for (const zip of missing) {
    lines.push(`ZIP ${zip} has no saved outline.`);
  }
  for (const event of guardEvents) {
    lines.push(
      `${event.jobName} kept ${event.dropStoreCount} of ${event.pricedStoreCount} stores priced in the last 2 days because the active-ZIP rule would drop more than the allowed share.`,
    );
  }
  return {
    lines,
    needsAttention:
      outside > 0 || zero > 0 || missing.length > 0 || guardEvents.length > 0,
  };
}

export async function loadMorningScopeInvariantFacts(): Promise<MorningScopeInvariantFacts> {
  const snapshot = await loadActiveZipScopeSnapshot();
  const pool = getDbPool();
  const zipCodes = snapshot.ok ? [...snapshot.zipCodes] : await listActiveMarketZipCodes();
  const approved = await pool.query<{ zip_code: string }>(
    `
      select zip_code
      from active_markets
      where status = 'active'
        and owner_price_approved
    `,
  );
  const approvedZipCodes = new Set(approved.rows.map((row) => row.zip_code.trim()));
  const touching = await loadCachedTouchingZips(zipCodes);
  const pricedZipCodes = zipCodes[0]
    ? flyerZipClusterMemberSet({
        flyerZipCode: zipCodes[0],
        activeZipCodes: zipCodes,
        touchingByActiveZip: touching.ok
          ? touching.touchingByZip
          : new Map(zipCodes.map((zipCode) => [zipCode, []])),
      })
    : new Set<string>();

  const stores = await pool.query<{
    id: string;
    postal_code: string | null;
    latitude: string | number;
    longitude: string | number;
    shopper_ranked: boolean | null;
    price_rows: number;
    priced_last_day: boolean;
  }>(
    `
      select
        stores.id,
        stores.postal_code,
        stores.latitude,
        stores.longitude,
        registry.shopper_ranked,
        (
          select count(*)::int
          from price_observations
          where price_observations.store_id = stores.id
        ) as price_rows,
        exists (
          select 1
          from price_observations
          where price_observations.store_id = stores.id
            and coalesce(price_observations.last_verified_at, price_observations.observed_at)
              >= now() - interval '1 day'
        ) as priced_last_day
      from stores
      left join chain_registry as registry
        on stores.id like registry.chain_id || '-%'
    `,
  );

  let outsideActiveZipPricedLastDay = 0;
  let inScopeZeroRowStores = 0;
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
    if (!decision.inScope && row.priced_last_day) {
      outsideActiveZipPricedLastDay += 1;
    }
    const zip = normalizeStorePostalCode(row.postal_code) ?? "";
    const waiting =
      zip.length === 5 && !pricedZipCodes.has(zip) && !approvedZipCodes.has(zip);
    if (
      decision.inScope &&
      Number(row.price_rows) === 0 &&
      row.shopper_ranked !== false &&
      !waiting
    ) {
      inScopeZeroRowStores += 1;
    }
  }
  const missingOutlineZipCodes = await loadMissingActiveZipOutlines();
  const massDropGuardEvents = await loadRecentMassDropGuardEvents();
  return {
    outsideActiveZipPricedLastDay,
    inScopeZeroRowStores,
    missingOutlineZipCodes,
    massDropGuardEvents,
  };
}
