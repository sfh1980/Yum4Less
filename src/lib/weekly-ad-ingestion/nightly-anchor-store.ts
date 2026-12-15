import { isFixtureIngestMode } from "@/lib/fixture-ingest-policy";
import { retailerStoreNumber } from "@/lib/same-ad/same-ad-group";
import { getWeeklyAdIngestionClients } from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-service";

export type NightlyAnchorStoreRef = {
  id: string;
  chain: string;
  sourceStoreId?: string | null;
};

type NightlyAnchorClient = {
  chain: string;
  resolveNightlyRetailerStoreId?: (zipCode: string) => Promise<string | null>;
};

/**
 * Catalog row for the retailer store the weekly-ad adapter already resolves.
 * Matches the retailer number on `source_store_id`, then a `{chain}-{number}` id.
 */
export function catalogIdForRetailerStore(input: {
  chain: string;
  retailerStoreId: string;
  stores: readonly Pick<NightlyAnchorStoreRef, "id" | "sourceStoreId">[];
}): string | null {
  const wanted = retailerStoreNumber(input.retailerStoreId);
  if (wanted) {
    const numbered = input.stores.find(
      (store) => retailerStoreNumber(store.sourceStoreId) === wanted,
    );
    if (numbered) {
      return numbered.id;
    }
  }
  const raw = input.retailerStoreId.trim();
  if (!raw) {
    return null;
  }
  const prefixed = wanted ? `${input.chain}-${wanted}` : "";
  const byId = input.stores.find((store) => store.id === raw || (prefixed !== "" && store.id === prefixed));
  return byId?.id ?? null;
}

/**
 * Store id each store-page chain already fetches for the flyer ZIP.
 * Fixture ingest does not call a locator. A locator miss leaves that chain
 * on the flyer-ZIP rule.
 */
export async function resolveNightlyAnchorStoreIds(input: {
  zipCode: string;
  rankedChainIds: ReadonlySet<string>;
  stores: readonly NightlyAnchorStoreRef[];
  clients?: readonly NightlyAnchorClient[];
  fixtureMode?: boolean;
}): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  if (input.fixtureMode ?? isFixtureIngestMode()) {
    return ids;
  }
  const clients = input.clients ?? getWeeklyAdIngestionClients();
  for (const client of clients) {
    if (!input.rankedChainIds.has(client.chain) || !client.resolveNightlyRetailerStoreId) {
      continue;
    }
    let retailerStoreId: string | null = null;
    try {
      retailerStoreId = await client.resolveNightlyRetailerStoreId(input.zipCode);
    } catch (error) {
      console.warn(
        `[${client.chain}] nightly anchor store was not resolved: ${
          error instanceof Error ? error.message : "locator failed"
        }`,
      );
      continue;
    }
    if (!retailerStoreId) {
      continue;
    }
    const catalogId = catalogIdForRetailerStore({
      chain: client.chain,
      retailerStoreId,
      stores: input.stores.filter((store) => store.chain === client.chain),
    });
    if (!catalogId) {
      console.warn(
        `[${client.chain}] nightly anchor store ${retailerStoreId} is not an admitted store. That chain stays on the flyer ZIP rule.`,
      );
      continue;
    }
    ids.set(client.chain, catalogId);
  }
  return ids;
}
