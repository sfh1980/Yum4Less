import {
  classifyStoreActiveZipDrop,
  decideStoreActiveZipScope,
  loadActiveZipScopeSnapshot,
  type ActiveZipScopeSnapshot,
  type StoreScopeDropReason,
  type StoreScopeInput,
} from "@/lib/active-zip-scope";
import { getDbPool } from "@/lib/db";

export type ActiveZipScopeImpactDropReason = StoreScopeDropReason;

export type ActiveZipScopeImpactChainRow = {
  chain: string;
  priced: number;
  kept: number;
  dropped: number;
  dropsByReason: Record<ActiveZipScopeImpactDropReason, number>;
};

export type ActiveZipScopeImpactReport = {
  chains: ActiveZipScopeImpactChainRow[];
  groceryFileKept: number;
  groceryFilePriced: number;
};

const DROP_REASONS: ActiveZipScopeImpactDropReason[] = [
  "zip_plus4",
  "no postal",
  "other ZIP",
  "no outline",
  "missing coordinates",
  "invalid postal",
];

const GROCERY_FILE_SOURCES = new Set(["osm-extract", "openstreetmap-overpass"]);

function emptyDropCounts(): Record<ActiveZipScopeImpactDropReason, number> {
  return {
    zip_plus4: 0,
    "no postal": 0,
    "other ZIP": 0,
    "no outline": 0,
    "missing coordinates": 0,
    "invalid postal": 0,
  };
}

function snapshotWithoutGuard(
  snapshot: ActiveZipScopeSnapshot,
): ActiveZipScopeSnapshot {
  if (!snapshot.ok) {
    return snapshot;
  }
  return { ...snapshot, guardKeepStoreIds: new Set() };
}

export function buildActiveZipScopeImpactReport(input: {
  stores: Array<
    StoreScopeInput & {
      sourceName?: string | null;
    }
  >;
  snapshot: ActiveZipScopeSnapshot;
}): ActiveZipScopeImpactReport {
  const snapshot = snapshotWithoutGuard(input.snapshot);
  const byChain = new Map<string, ActiveZipScopeImpactChainRow>();
  let groceryFileKept = 0;
  let groceryFilePriced = 0;

  for (const store of input.stores) {
    const chain = store.sourceName?.trim() || "(no source)";
    const row =
      byChain.get(chain) ??
      ({
        chain,
        priced: 0,
        kept: 0,
        dropped: 0,
        dropsByReason: emptyDropCounts(),
      } satisfies ActiveZipScopeImpactChainRow);
    row.priced += 1;
    const decision = decideStoreActiveZipScope(store, snapshot);
    if (decision.inScope) {
      row.kept += 1;
    } else {
      row.dropped += 1;
      const reason = classifyStoreActiveZipDrop(store, snapshot) ?? "no postal";
      row.dropsByReason[reason] += 1;
    }
    byChain.set(chain, row);
    if (GROCERY_FILE_SOURCES.has(chain)) {
      groceryFilePriced += 1;
      if (decision.inScope) {
        groceryFileKept += 1;
      }
    }
  }

  return {
    chains: [...byChain.values()].sort((left, right) =>
      left.chain.localeCompare(right.chain),
    ),
    groceryFileKept,
    groceryFilePriced,
  };
}

export function formatActiveZipScopeImpactReport(
  report: ActiveZipScopeImpactReport,
): string {
  const lines = [
    "Active-ZIP scope impact (read-only). Stores priced in the last 2 days.",
  ];
  for (const row of report.chains) {
    const reasons = DROP_REASONS.filter((reason) => row.dropsByReason[reason] > 0)
      .map((reason) => `${reason} ${row.dropsByReason[reason]}`)
      .join(", ");
    lines.push(
      `${row.chain}: ${row.priced} priced, ${row.kept} kept, ${row.dropped} dropped${
        reasons ? ` (${reasons})` : ""
      }.`,
    );
  }
  lines.push(
    `grocery-file (osm-extract + openstreetmap-overpass): ${groceryFilePricedSafe(report)} priced, ${report.groceryFileKept} kept.`,
  );
  return lines.join("\n");
}

function groceryFilePricedSafe(report: ActiveZipScopeImpactReport): number {
  return report.groceryFilePriced;
}

export async function loadActiveZipScopeImpactReport(): Promise<ActiveZipScopeImpactReport> {
  const snapshot = await loadActiveZipScopeSnapshot(getDbPool(), {
    job: "active-zip-scope-impact",
  });
  const stores = await getDbPool().query<{
    id: string;
    postal_code: string | null;
    latitude: string | number | null;
    longitude: string | number | null;
    source_name: string | null;
  }>(
    `
      select
        stores.id,
        stores.postal_code,
        stores.latitude,
        stores.longitude,
        stores.source_name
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
      order by stores.source_name, stores.id
    `,
  );
  return buildActiveZipScopeImpactReport({
    snapshot,
    stores: stores.rows.map((row) => ({
      id: row.id,
      postalCode: row.postal_code,
      latitude: row.latitude,
      longitude: row.longitude,
      sourceName: row.source_name,
    })),
  });
}
