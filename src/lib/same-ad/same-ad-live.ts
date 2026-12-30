import { buildFlippFlyersUrl } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import type { FlippFlyerSummary } from "@/lib/weekly-ad-ingestion/flipp-weekly-ad-feed";
import {
  buildFlippFlyerDocumentUrl,
  parseFlippFlyerDocument,
  type FlippFlyerDocument,
} from "@/lib/weekly-ad-ingestion/flipp-flyer-document";
import { parsePublixWeeklyAd } from "@/lib/weekly-ad-ingestion/parse-publix-weekly-ad";
import { parseTargetWeeklyAd } from "@/lib/weekly-ad-ingestion/parse-target-weekly-ad";
import { parseWholeFoodsWeeklyAd } from "@/lib/weekly-ad-ingestion/parse-whole-foods-weekly-ad";
import { buildPublixWeeklyAdUrl } from "@/lib/weekly-ad-ingestion/publix-weekly-ad-url";
import { fetchPublixWeeklyAdPage } from "@/lib/weekly-ad-ingestion/publix-weekly-ad-fetcher";
import { resolvePublixStoreForZip } from "@/lib/weekly-ad-ingestion/publix-weekly-ad-store";
import { fetchTargetWeeklyAdPromotionPayloads } from "@/lib/weekly-ad-ingestion/target-weekly-ad-fetcher";
import { resolveTargetStoreForZip } from "@/lib/weekly-ad-ingestion/target-weekly-ad-store";
import { fetchWholeFoodsSalesFlyerHtml } from "@/lib/weekly-ad-ingestion/whole-foods-weekly-ad-fetcher";
import { retailerStoreNumber } from "@/lib/same-ad/same-ad-group";
import {
  publixPageIsPartial,
  readStorePageWithRetries,
  sectionReadCounts,
} from "@/lib/same-ad/same-ad-page-retry";
import { loadSameAdSettings } from "@/lib/same-ad/same-ad-repository";
import { readSameAdHttp, SameAdBlockedError } from "@/lib/same-ad/same-ad-http";
import type {
  FlyerItemsRead,
  FlyerListRead,
  SameAdChain,
  SameAdFetchers,
  SameAdStore,
  StorePageAd,
  StorePromotionAd,
} from "@/lib/same-ad/same-ad-run";
import type { PricedItem } from "@/lib/same-ad/same-ad-group";

/**
 * Live readers for the owner command. They parse an ad identity and do not
 * write price_observations. Tests inject fetchers and do not import this file.
 */
export function createLiveSameAdFetchers(): SameAdFetchers {
  return {
    listFlyers: listFlyers,
    readFlyerItems: readFlyerItems,
    readStorePage: readStorePage,
    readStorePromotions: readStorePromotions,
  };
}

async function listFlyers(zipCode: string): Promise<FlyerListRead> {
  const read = await readSameAdHttp({ url: buildFlippFlyersUrl(zipCode) });
  if (!read.ok && read.stop) {
    return { kind: "stop", status: read.status };
  }
  if (!read.ok) {
    return { kind: "error", message: read.message };
  }
  return { kind: "flyers", flyers: flyerSummaries(read.body) };
}

async function readFlyerItems(flyerId: string, zipCode: string): Promise<FlyerItemsRead> {
  const id = Number(flyerId);
  if (!Number.isInteger(id)) {
    return { kind: "error", message: `Flyer id ${flyerId} is not a number.` };
  }
  const read = await readSameAdHttp({
    url: buildFlippFlyerDocumentUrl({ flyerId: id, postalCode: zipCode }),
  });
  if (!read.ok && read.stop) {
    return { kind: "stop", status: read.status };
  }
  if (!read.ok) {
    return { kind: "error", message: read.message };
  }
  if (!read.body || typeof read.body !== "object") {
    return { kind: "error", message: `Flyer ${flyerId} did not return a document.` };
  }
  const offers = parseFlippFlyerDocument(read.body as FlippFlyerDocument);
  return {
    kind: "items",
    items: offers.map((offer) => ({ name: offer.productName, price: offer.price })),
  };
}

function flyerSummaries(body: unknown): FlippFlyerSummary[] {
  if (Array.isArray(body)) {
    return body.filter((entry) => entry && typeof entry === "object") as FlippFlyerSummary[];
  }
  if (body && typeof body === "object" && Array.isArray((body as { flyers?: unknown }).flyers)) {
    return (body as { flyers: FlippFlyerSummary[] }).flyers;
  }
  return [];
}

async function readStorePage(store: SameAdStore, chain: SameAdChain): Promise<StorePageAd> {
  if (chain.weeklyAdAdapter !== "publix-weekly-ad") {
    return { kind: "error", message: `No store-page reader for ${chain.weeklyAdAdapter ?? "this adapter"}.` };
  }
  return readPublixPage(store);
}

async function readPublixPage(store: SameAdStore): Promise<StorePageAd> {
  const storeNumber = Number.parseInt(store.sourceStoreId ?? "", 10);
  const cookie = Number.isFinite(storeNumber) && storeNumber > 0
    ? {
        StoreName: "Publix",
        StoreNumber: storeNumber,
        Option: "ACFHLNOTY",
        ShortStoreName: "Publix",
      }
    : (await resolvePublixStoreForZip(store.zipCode)).storeCookie;
  if (!cookie) {
    return { kind: "missing" };
  }
  try {
    const settings = await loadSameAdSettings();
    return await readStorePageWithRetries({
      retryLimit: settings.pageRetryLimit,
      budgetMs: settings.pageRetryBudgetMs,
      read: async () => {
        const page = await fetchPublixWeeklyAdPage({
          url: buildPublixWeeklyAdUrl({ zipCode: store.zipCode }),
          storeCookie: cookie,
          zipCode: store.zipCode,
          sectionRetryLimit: settings.pageRetryLimit,
          sectionRetryBudgetMs: settings.pageRetryBudgetMs,
        });
        if (page.gotoStatus === 403 || page.gotoStatus === 429) {
          throw new SameAdBlockedError(page.gotoStatus);
        }
        const offers = parsePublixWeeklyAd({
          html: page.html,
          networkJsonBodies: page.networkJsonBodies,
        });
        const fullyLoaded = !publixPageIsPartial(page.sectionLogs);
        const counts = sectionReadCounts(page.sectionLogs);
        const pageRead = {
          attempts: 1,
          sectionsLoaded: counts.sectionsLoaded,
          sectionsTimedOut: counts.sectionsTimedOut,
          elapsedMs: 0,
          budgetMs: settings.pageRetryBudgetMs,
        };
        if (offers.length === 0 && fullyLoaded) {
          return { kind: "missing", pageRead };
        }
        return {
          kind: "ad",
          items: offers.map((offer) => ({ name: offer.productName, price: offer.price })),
          validFrom: offers.find((offer) => offer.validFrom)?.validFrom ?? null,
          validThrough: offers.find((offer) => offer.validThrough)?.validThrough ?? null,
          fullyLoaded,
          pageRead,
        };
      },
    });
  } catch (error) {
    if (error instanceof SameAdBlockedError) {
      return { kind: "stop", status: error.status };
    }
    const message = error instanceof Error ? error.message : "Publix page failed";
    if (/\b403\b/.test(message)) {
      return { kind: "stop", status: 403 };
    }
    if (/\b429\b/.test(message)) {
      return { kind: "stop", status: 429 };
    }
    return { kind: "error", message };
  }
}

async function resolveTargetRetailerId(
  store: SameAdStore,
): Promise<{ storeId: string } | { detail: string }> {
  const existing = retailerStoreNumber(store.sourceStoreId);
  if (existing) {
    return { storeId: existing };
  }
  const where = /^\d{5}$/.test(store.zipCode) ? `ZIP ${store.zipCode}` : "this store";
  try {
    const located = await resolveTargetStoreForZip(store.zipCode, {
      latitude: typeof store.latitude === "number" ? store.latitude : undefined,
      longitude: typeof store.longitude === "number" ? store.longitude : undefined,
      skipEnvOverride: true,
    });
    if (!located) {
      return { detail: `Locator could not resolve a Target store for ${where}.` };
    }
    return { storeId: located.storeId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Locator failed.";
    if (/\b403\b/.test(message) || /\b429\b/.test(message)) {
      throw error instanceof Error ? error : new Error(message);
    }
    return { detail: `Locator could not resolve a Target store for ${where}. ${message}` };
  }
}

async function readStorePromotions(
  store: SameAdStore,
  chain: SameAdChain,
): Promise<StorePromotionAd> {
  try {
    if (chain.weeklyAdAdapter === "target-weekly-ad") {
      const resolved = await resolveTargetRetailerId(store);
      if ("detail" in resolved) {
        return { kind: "unconfirmed", detail: resolved.detail };
      }
      const payload = await fetchTargetWeeklyAdPromotionPayloads({
        storeId: resolved.storeId,
      });
      return itemsOrMissing(parseTargetWeeklyAd({ promotionDetails: payload.details }));
    }
    if (!store.sourceStoreId?.trim()) {
      return { kind: "unconfirmed", detail: "No retailer store id on this row." };
    }
    if (chain.weeklyAdAdapter === "whole-foods-weekly-ad") {
      const page = await fetchWholeFoodsSalesFlyerHtml({ storeId: store.sourceStoreId });
      return itemsOrMissing(parseWholeFoodsWeeklyAd({ html: page.html }));
    }
    return {
      kind: "error",
      message: `No promotion reader for ${chain.weeklyAdAdapter ?? "this adapter"}.`,
    };
  } catch (error) {
    if (error instanceof SameAdBlockedError) {
      return { kind: "stop", status: error.status };
    }
    const message = error instanceof Error ? error.message : "Promotions failed";
    if (/\b403\b/.test(message)) {
      return { kind: "stop", status: 403 };
    }
    if (/\b429\b/.test(message)) {
      return { kind: "stop", status: 429 };
    }
    return { kind: "error", message };
  }
}

function itemsOrMissing(
  offers: readonly { productName: string; price: number }[],
): StorePromotionAd {
  const items: PricedItem[] = offers.map((offer) => ({
    name: offer.productName,
    price: offer.price,
  }));
  if (items.length === 0) {
    return { kind: "missing" };
  }
  return { kind: "items", items };
}
