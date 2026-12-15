import type {
  WeeklyAdIngestionResult,
  WeeklyAdOfferSyncSummary,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";
import {
  ANCHOR_FLYER_HASH_GROUP,
  type PlannedAdGroup,
} from "@/lib/weekly-ad-ingestion/weekly-ad-group-plan";

export type WeeklyAdGroupReport = {
  chain: string;
  groupKey: string;
  hashGroupKey: string;
  anchorLabel: string;
  storeCount: number;
  pricedStoreCount: number;
  action: PlannedAdGroup["action"];
  reason: string | null;
  rows: number;
  outsideState: string | null;
  kind: PlannedAdGroup["kind"];
  failLoud: boolean;
  newGroup: boolean;
  status: "ok" | "error" | "skipped";
};

export async function executeWeeklyAdGroupPlan(input: {
  plan: readonly PlannedAdGroup[];
  stores: readonly { id: string; name: string; chain: string }[];
  ingest: (
    item: PlannedAdGroup,
    store: { id: string; name: string },
  ) => Promise<WeeklyAdIngestionResult>;
  syncStores: (
    item: PlannedAdGroup,
    result: WeeklyAdIngestionResult,
  ) => Promise<WeeklyAdOfferSyncSummary[]>;
}): Promise<{
  results: WeeklyAdIngestionResult[];
  syncSummaries: WeeklyAdOfferSyncSummary[];
  groupReports: WeeklyAdGroupReport[];
}> {
  const storesById = new Map(input.stores.map((store) => [store.id, store]));
  const results: WeeklyAdIngestionResult[] = [];
  const syncSummaries: WeeklyAdOfferSyncSummary[] = [];
  const groupReports: WeeklyAdGroupReport[] = [];
  const anchorResultByChain = new Map<string, WeeklyAdIngestionResult>();

  for (const item of input.plan) {
    if (item.action === "skip") {
      groupReports.push(reportFor(item, "skipped", 0, 0));
      continue;
    }

    const source =
      item.action === "copy" ? anchorResultByChain.get(item.chain) : undefined;
    if (item.action === "copy" && !source) {
      groupReports.push({
        ...reportFor(item, "skipped", 0, 0),
        action: "skip",
        reason: "no anchor fetch",
      });
      continue;
    }

    let result = source;
    if (item.action === "fetch") {
      const store = storesById.get(item.anchorStoreId) ?? {
        id: item.anchorStoreId,
        name: item.anchorStoreName,
      };
      try {
        result = await input.ingest(item, store);
      } catch (error) {
        result = failedResult(item, error);
      }
      result.failLoud = item.failLoud;
      results.push(result);
      if (item.hashGroupKey === ANCHOR_FLYER_HASH_GROUP && result.status !== "error") {
        anchorResultByChain.set(item.chain, result);
      }
    }

    if (!result) {
      groupReports.push(reportFor(item, "skipped", 0, 0));
      continue;
    }

    const summaries = await input.syncStores(item, result);
    for (const summary of summaries) {
      syncSummaries.push({ ...summary, failLoud: item.failLoud });
    }
    const rows = summaries.reduce(
      (sum, summary) => sum + summary.syncedCount + summary.skippedCount,
      0,
    );
    const pricedStoreCount = new Set(
      summaries
        .filter((summary) => summary.failedCount === 0 && summary.syncedCount + summary.skippedCount > 0)
        .map((summary) => summary.storeId),
    ).size;
    groupReports.push(
      reportFor(
        item,
        result.status === "error" ? "error" : "ok",
        rows,
        pricedStoreCount,
      ),
    );
  }

  return { results, syncSummaries, groupReports };
}

function reportFor(
  item: PlannedAdGroup,
  status: WeeklyAdGroupReport["status"],
  rows: number,
  pricedStoreCount: number,
): WeeklyAdGroupReport {
  return {
    chain: item.chain,
    groupKey: item.groupKey,
    hashGroupKey: item.hashGroupKey,
    anchorLabel: item.anchorLabel,
    storeCount: item.storeIds.length,
    pricedStoreCount,
    action: item.action,
    reason: item.reason,
    rows,
    outsideState: item.outsideState,
    kind: item.kind,
    failLoud: item.failLoud,
    newGroup: item.newGroup,
    status,
  };
}

function failedResult(item: PlannedAdGroup, error: unknown): WeeklyAdIngestionResult {
  const message = error instanceof Error ? error.message : "Weekly-ad group failed.";
  return {
    chain: item.chain as WeeklyAdIngestionResult["chain"],
    label: `${item.chain} weekly ad ingestion`,
    status: "error",
    provenance: "weekly-ad-scrape",
    retrievalMode: "none",
    configured: true,
    fallbackUsed: false,
    offers: [],
    missDetail: message,
    message,
    fetchedAt: new Date().toISOString(),
    termsNote: "Weekly-ad prices are directional until verified in store.",
    failLoud: item.failLoud,
  };
}
