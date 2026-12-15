import { getDbPool } from "@/lib/db";
import {
  insertPriceObservationIfChanged,
  parseObservationTimestamp,
  touchStoreVerification,
} from "@/lib/price-observation-writes";
import { logServerError } from "@/lib/server-log";
import { flyerLineLooksLikeJunk } from "@/lib/weekly-ad-ingestion/weekly-ad-junk-heuristics";
import { MIN_WEEKLY_AD_MATCH_CONFIDENCE } from "@/lib/weekly-ad-ingestion/weekly-ad-ingredient-matching";
import {
  readWeeklyAdFlyerHash,
  refreshUnchangedWeeklyAdVerification,
  rememberWeeklyAdFlyerHash,
  shouldSkipUnchangedFlyerPersist,
  weeklyAdFlyerContentHash,
  weeklyAdStoresCoveredByFlyer,
} from "@/lib/weekly-ad-ingestion/weekly-ad-flyer-hash";
import type {
  WeeklyAdIngestionResult,
  WeeklyAdOffer,
  WeeklyAdOfferSyncSummary,
} from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";
import { getWeeklyAdSourceName } from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";

export async function syncWeeklyAdOffersToPriceObservations(input: {
  result: WeeklyAdIngestionResult;
  /**
   * Chain hash stored before this run's writes. Fan-out passes one value to
   * every store so the first store's remember() cannot make the rest look unchanged.
   * Omit it only for a single-store caller, which reads the table itself.
   */
  previousFlyerHash?: string | null;
  /** Flyer-hash group. Omit it to use the anchor group (rows from before group keys). */
  flyerGroupKey?: string;
}): Promise<WeeklyAdOfferSyncSummary> {
  const baseSummary: WeeklyAdOfferSyncSummary = {
    chain: input.result.chain,
    storeId: "",
    syncedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    retrievalMode: input.result.retrievalMode,
    message: input.result.message,
  };

  if (input.result.offers.length === 0) {
    return {
      ...baseSummary,
      message:
        input.result.message ||
        `No ${input.result.chain} weekly-ad offers were available to sync into PostgreSQL.`,
    };
  }

  const storeId = input.result.offers[0]?.storeId;
  if (!storeId) {
    return baseSummary;
  }

  const offersToPersist = selectBestWeeklyAdOffersPerIngredient(input.result.offers);
  const contentHash = weeklyAdFlyerContentHash(offersToPersist);
  const previousHash =
    input.previousFlyerHash !== undefined
      ? input.previousFlyerHash
      : await readWeeklyAdFlyerHash(input.result.chain, input.flyerGroupKey);
  const sourceName = getWeeklyAdSourceName(input.result.chain);
  const sourceRecordIdFor = (offer: WeeklyAdOffer) =>
    `${offer.storeId}:${offer.ingredientId}:${offer.productName}`;
  const targetStoreIds = [
    ...new Set(offersToPersist.map((offer) => offer.storeId).filter(Boolean)),
  ];
  const offerCountByStore = new Map<string, number>();
  for (const offer of offersToPersist) {
    if (!offer.storeId) {
      continue;
    }
    offerCountByStore.set(offer.storeId, (offerCountByStore.get(offer.storeId) ?? 0) + 1);
  }
  const hashUnchanged = Boolean(previousHash) && previousHash === contentHash;
  const coveredStoreIds = hashUnchanged
    ? await weeklyAdStoresCoveredByFlyer({
        storeIds: targetStoreIds,
        sourceName,
        sourceRecordIds: offersToPersist.map(sourceRecordIdFor),
        offerCountByStore,
      })
    : new Set<string>();
  const everyStoreCovered =
    targetStoreIds.length > 0 &&
    targetStoreIds.every((storeId) => coveredStoreIds.has(storeId));
  const validThroughBySourceRecordId = latestValidThroughBySourceRecord(
    offersToPersist,
    sourceRecordIdFor,
  );
  if (
    shouldSkipUnchangedFlyerPersist({
      previousHash,
      nextHash: contentHash,
      targetStoresHaveObservations: everyStoreCovered,
    })
  ) {
    await refreshUnchangedWeeklyAdVerification({
      storeIds: targetStoreIds,
      sourceName,
      sourceRecordIds: offersToPersist.map(sourceRecordIdFor),
      validThroughBySourceRecordId,
    });
    return {
      ...baseSummary,
      storeId,
      skippedCount: offersToPersist.length,
      message: `${input.result.chain} weekly-ad flyer hash unchanged for ${targetStoreIds.join(", ")}; skipped PostgreSQL rewrite.`,
    };
  }

  const storesToRefresh = targetStoreIds.filter((storeId) => coveredStoreIds.has(storeId));
  const offersToWrite = offersToPersist.filter(
    (offer) => !coveredStoreIds.has(offer.storeId),
  );
  if (storesToRefresh.length > 0) {
    await refreshUnchangedWeeklyAdVerification({
      storeIds: storesToRefresh,
      sourceName,
      sourceRecordIds: offersToPersist
        .filter((offer) => coveredStoreIds.has(offer.storeId))
        .map(sourceRecordIdFor),
      validThroughBySourceRecordId,
    });
  }

  let syncedCount = 0;
  let skippedCount = offersToPersist.length - offersToWrite.length;
  let failedCount = 0;

  for (const offer of offersToWrite) {
    const outcome = await persistWeeklyAdOffer(offer, input.result);
    if (outcome === "inserted") {
      syncedCount += 1;
    } else if (outcome === "failed") {
      failedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  if (failedCount > 0) {
    return {
      ...baseSummary,
      storeId,
      syncedCount,
      skippedCount,
      failedCount,
      message: `${input.result.chain} weekly-ad sync reported ${failedCount} persist failure(s) for ${storeId}. Check logs for storeId, ingredientId, and sourceRecordId.`,
    };
  }

  if (syncedCount === 0) {
    return {
      ...baseSummary,
      storeId,
      skippedCount,
      failedCount,
      message: `${input.result.chain} weekly-ad offers were parsed, but none met the minimum ingredient match threshold for PostgreSQL sync.`,
    };
  }

  await rememberWeeklyAdFlyerHash({
    chain: input.result.chain,
    contentHash,
    offerCount: syncedCount,
    rawCardCount: input.result.rawCardCount,
    groupKey: input.flyerGroupKey,
  });

  const writtenStoreId = offersToWrite.find((offer) => offer.storeId)?.storeId ?? storeId;
  const refreshNote =
    storesToRefresh.length > 0
      ? ` Refreshed last_verified_at for ${storesToRefresh.join(", ")}; skipped PostgreSQL rewrite for those stores.`
      : "";

  return {
    ...baseSummary,
    storeId: writtenStoreId,
    syncedCount,
    skippedCount,
    failedCount,
    message: `Synced ${syncedCount} ${input.result.chain} weekly-ad price observation(s) into PostgreSQL for ${writtenStoreId}.${refreshNote} Ranked meal pricing can read these rows on the next DB snapshot while chain rollout gates still apply.`,
  };
}

type PersistWeeklyAdOutcome = "inserted" | "skipped" | "failed";

async function persistWeeklyAdOffer(
  offer: WeeklyAdOffer,
  result: WeeklyAdIngestionResult,
): Promise<PersistWeeklyAdOutcome> {
  // Ranked writes keep one current row per store + ingredient; higher-trust
  // official API prices supersede weekly-ad rows for the same ingredient.
  if (!offer.ingredientId) {
    return "skipped";
  }

  if (flyerLineLooksLikeJunk(offer.productName)) {
    return "skipped";
  }

  if (
    offer.matchConfidence !== undefined &&
    offer.matchConfidence < MIN_WEEKLY_AD_MATCH_CONFIDENCE
  ) {
    return "skipped";
  }

  const sourceName = getWeeklyAdSourceName(result.chain);
  const observedAt = parseObservationTimestamp(offer.observedAt);
  const sourceRecordId = `${offer.storeId}:${offer.ingredientId}:${offer.productName}`;

  try {
    const outcome = await insertPriceObservationIfChanged({
      storeId: offer.storeId,
      ingredientId: offer.ingredientId,
      price: offer.price,
      saleLabel: offer.saleLabel ?? `${result.chain} weekly-ad special`,
      observedAt,
      sourceName,
      sourceRecordId,
      confidenceScore: offer.matchConfidence ?? offer.confidenceScore,
      notes: buildWeeklyAdObservationNotes(offer, result),
      validFrom: parseOptionalObservationTimestamp(offer.validFrom),
      validThrough: parseOptionalObservationTimestamp(offer.validThrough),
    });

    if (outcome === "skipped-unchanged" || outcome === "skipped-superseded") {
      return "skipped";
    }

    await touchStoreVerification({
      storeId: offer.storeId,
      sourceName,
    });

    return "inserted";
  } catch (error) {
    logServerError("weekly-ad-offer-sync.persistWeeklyAdOffer", error, {
      chain: result.chain,
      storeId: offer.storeId,
      ingredientId: offer.ingredientId,
      sourceRecordId,
      productName: offer.productName,
    });
    return "failed";
  }
}

function offerValidFromIsFuture(offer: WeeklyAdOffer, now: Date): boolean {
  const validFrom = parseOptionalObservationTimestamp(offer.validFrom);
  return Boolean(validFrom && validFrom.getTime() > now.getTime());
}

function offerBeats(next: WeeklyAdOffer, current: WeeklyAdOffer): boolean {
  const currentConfidence = current.matchConfidence ?? current.confidenceScore;
  const nextConfidence = next.matchConfidence ?? next.confidenceScore;
  return (
    nextConfidence > currentConfidence ||
    (nextConfidence === currentConfidence && next.price < current.price)
  );
}

/**
 * One current offer per ingredient. A future offer is kept beside it only
 * when that future offer is cheaper. An ingredient with only a future offer
 * keeps that offer so it can surface once its start date arrives.
 */
export function selectBestWeeklyAdOffersPerIngredient(
  offers: WeeklyAdOffer[],
  now: Date = new Date(),
): WeeklyAdOffer[] {
  const currentByIngredient = new Map<string, WeeklyAdOffer>();
  const futureByIngredient = new Map<string, WeeklyAdOffer>();

  for (const offer of offers) {
    if (!offer.ingredientId) {
      continue;
    }
    const bucket = offerValidFromIsFuture(offer, now)
      ? futureByIngredient
      : currentByIngredient;
    const current = bucket.get(offer.ingredientId);
    if (!current || offerBeats(offer, current)) {
      bucket.set(offer.ingredientId, offer);
    }
  }

  const selected: WeeklyAdOffer[] = [];
  const ingredientIds = new Set([
    ...currentByIngredient.keys(),
    ...futureByIngredient.keys(),
  ]);
  for (const ingredientId of ingredientIds) {
    const current = currentByIngredient.get(ingredientId);
    const future = futureByIngredient.get(ingredientId);
    if (current) {
      selected.push(current);
    }
    if (future && (!current || future.price < current.price)) {
      selected.push(future);
    }
  }
  return selected;
}

function latestValidThroughBySourceRecord(
  offers: WeeklyAdOffer[],
  sourceRecordIdFor: (offer: WeeklyAdOffer) => string,
): Map<string, Date | null> {
  const byRecord = new Map<string, Date | null>();
  for (const offer of offers) {
    const sourceRecordId = sourceRecordIdFor(offer);
    const next = parseOptionalObservationTimestamp(offer.validThrough) ?? null;
    const previous = byRecord.get(sourceRecordId);
    if (previous === undefined || (next && (!previous || next.getTime() > previous.getTime()))) {
      byRecord.set(sourceRecordId, next);
    }
  }
  return byRecord;
}

function parseOptionalObservationTimestamp(value: string | undefined) {
  if (!value || Number.isNaN(Date.parse(value))) {
    return undefined;
  }

  return new Date(value);
}

function buildWeeklyAdObservationNotes(
  offer: WeeklyAdOffer,
  result: WeeklyAdIngestionResult,
) {
  const modeLabel =
    result.retrievalMode === "live"
      ? "current weekly-ad scrape"
      : "saved weekly-ad snapshot";
  return `${modeLabel}; matched ${offer.productName}; verify package size and sale timing in store.`;
}

/** All-time weekly-ad row counts in Postgres — intentionally ignores the 24h ranked-read window. */
export async function getWeeklyAdIngestionStatusSummaries(input: {
  storeIds: string[];
}): Promise<
  import("@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types").WeeklyAdIngestionStatusSummary[]
> {
  if (input.storeIds.length === 0 || !process.env.DATABASE_URL) {
    return [];
  }

  try {
    const pool = getDbPool();
    const result = await pool.query<{
      store_id: string;
      source_name: string;
      observation_count: number;
      last_captured_at: string;
    }>(
      `
        select
          store_id,
          source_name,
          count(*)::int as observation_count,
          max(captured_at) as last_captured_at
        from price_observations
        where store_id = any($1::text[])
          and source_name like '%-weekly-ad-scrape'
        group by store_id, source_name
        order by last_captured_at desc
      `,
      [input.storeIds],
    );

    return result.rows.map((row) => ({
      chain: parseWeeklyAdChainFromSource(row.source_name),
      storeId: row.store_id,
      sourceName: row.source_name,
      observationCount: row.observation_count,
      lastCapturedAt: row.last_captured_at,
      message: `${row.observation_count} all-time scraped weekly-ad row(s) in PostgreSQL for ${row.store_id} (${row.source_name}); not a freshness signal.`,
    }));
  } catch {
    return [];
  }
}

function parseWeeklyAdChainFromSource(sourceName: string) {
  return sourceName.replace(/-weekly-ad-scrape$/, "") as WeeklyAdOffer["chain"];
}
