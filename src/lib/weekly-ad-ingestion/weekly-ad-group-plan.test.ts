import { describe, expect, it } from "vitest";
import { graduationProgressAfterNight } from "@/lib/chain-price-graduation";
import { shouldFailWeeklyAdIngestExit } from "@/lib/ingest/ingest-script-exit-policy";
import { FIXTURE_CHAIN_MEMBERSHIP } from "@/lib/chain-membership";
import { executeWeeklyAdGroupPlan } from "@/lib/weekly-ad-ingestion/weekly-ad-group-execute";
import {
  ANCHOR_FLYER_HASH_GROUP,
  formatWeeklyAdGroupDetailLine,
  morningAdGroupSentence,
  planAdGroupFetches,
  type AdGroupStore,
  type PlanAdGroupFetchesInput,
  type PlannedAdGroup,
  type SavedAdGroupRow,
} from "@/lib/weekly-ad-ingestion/weekly-ad-group-plan";
import type { WeeklyAdIngestionResult } from "@/lib/weekly-ad-ingestion/weekly-ad-ingestion-types";

const NOW = new Date("2026-12-15T12:00:00.000Z");
const WEEK = "2026-12-09";
const ANCHOR_ZIP = "23005";
const RANKED = new Set([
  "aldi",
  "food-lion",
  "publix",
  "whole-foods",
  "kroger",
  "lidl",
  "dollar-general",
  "walmart",
]);

function row(
  chainId: string,
  zipCode: string,
  match: SavedAdGroupRow["match"],
  groupKey: string | null,
  extra: Partial<SavedAdGroupRow> = {},
): SavedAdGroupRow {
  return {
    chainId,
    zipCode,
    storeId: "",
    match,
    groupKey,
    mode: "flipp_regional",
    adWeek: WEEK,
    checkedAt: NOW.toISOString(),
    ...extra,
  };
}

function store(
  id: string,
  chain: string,
  zipCodes: string[],
  extra: Partial<AdGroupStore> = {},
): AdGroupStore {
  return {
    id,
    name: id,
    chain,
    admittingZipCodes: zipCodes,
    ...extra,
  };
}

function plan(extra: Partial<PlanAdGroupFetchesInput> & Pick<PlanAdGroupFetchesInput, "stores" | "savedRows">): PlannedAdGroup[] {
  return planAdGroupFetches({
    anchorZip: ANCHOR_ZIP,
    pricedZipCodes: new Set([ANCHOR_ZIP, "23111", "23220", "23059"]),
    approvedZipCodes: new Set(),
    caps: { maxNewGroupsPerNight: 1, maxFetchesPerChainPerNight: 10 },
    now: NOW,
    currentAdWeek: WEEK,
    pricedBefore: new Set(),
    graduated: new Set(),
    shopperRankedChainIds: RANKED,
    ...extra,
  });
}

function fetches(items: readonly PlannedAdGroup[], chain: string): PlannedAdGroup[] {
  return items.filter((item) => item.chain === chain && item.action === "fetch");
}

function writtenIds(items: readonly PlannedAdGroup[]): string[] {
  return items.filter((item) => item.action !== "skip").flatMap((item) => item.storeIds);
}

describe("weekly-ad groups from the same-ad check", () => {
  it("fetches each Aldi group once and keeps the 23005 group on its own stores", () => {
    const items = plan({
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-23111", "aldi", ["23111"]),
        store("aldi-23220", "aldi", ["23220"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
        row("aldi", "23111", "same", "content:8251856"),
        row("aldi", "23220", "different", "content:8251855"),
      ],
    });
    const aldiFetches = fetches(items, "aldi");
    expect(aldiFetches.map((item) => item.groupKey).sort()).toEqual([
      "content:8251855",
      "content:8251856",
    ]);
    const existing = aldiFetches.find((item) => item.groupKey === "content:8251856");
    const added = aldiFetches.find((item) => item.groupKey === "content:8251855");
    expect(existing).toMatchObject({
      hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
      zipCode: ANCHOR_ZIP,
      anchorLabel: ANCHOR_ZIP,
      newGroup: false,
      failLoud: true,
      storeIds: ["aldi-23005", "aldi-23111"],
    });
    expect(added).toMatchObject({
      hashGroupKey: "content:8251855",
      zipCode: "23220",
      newGroup: true,
      failLoud: false,
      storeIds: ["aldi-23220"],
    });
    expect(existing?.storeIds).not.toEqual(expect.arrayContaining(added?.storeIds ?? []));
  });

  it("treats the second Aldi group as the one new group and graduates it after three priced nights", () => {
    const savedRows = [
      row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
      row("aldi", "23220", "different", "content:8251855"),
      row("food-lion", "23226", "different", "content:food-lion-2"),
    ];
    const stores = [
      store("aldi-23005", "aldi", [ANCHOR_ZIP]),
      store("aldi-23220", "aldi", ["23220"]),
      store("food-lion-2", "food-lion", ["23226"]),
    ];
    const firstNight = plan({ stores, savedRows, pricedZipCodes: new Set([ANCHOR_ZIP, "23220", "23226"]) });
    const newFetches = firstNight.filter((item) => item.action === "fetch" && item.newGroup);
    expect(newFetches.map((item) => `${item.chain}|${item.groupKey}`)).toEqual([
      "aldi|content:8251855",
    ]);
    expect(firstNight.find((item) => item.groupKey === "content:food-lion-2")?.reason).toBe(
      "not fetched this night",
    );

    let nights = 0;
    let graduated = false;
    for (let night = 0; night < 3; night += 1) {
      const next = graduationProgressAfterNight({
        alreadyGraduated: graduated,
        pricedGoodNights: nights,
        pricedTonight: true,
      });
      nights = next.pricedGoodNights;
      graduated = next.priceGraduated;
    }
    expect(nights).toBe(3);
    expect(graduated).toBe(true);

    const after = plan({
      stores: stores.filter((item) => item.chain === "aldi"),
      savedRows: savedRows.filter((item) => item.chainId === "aldi"),
      graduated: new Set(["aldi|content:8251855"]),
      pricedBefore: new Set(["aldi|content:8251855"]),
    });
    expect(after.find((item) => item.groupKey === "content:8251855")).toMatchObject({
      newGroup: false,
      failLoud: true,
      graduated: true,
    });
  });

  it("leaves a Charlotte group unfetched until that ZIP is approved", () => {
    const stores = [store("food-lion-28269", "food-lion", ["28269"])];
    const savedRows = [row("food-lion", "28269", "different", "content:charlotte")];
    const shared = {
      stores,
      savedRows,
      pricedZipCodes: new Set([ANCHOR_ZIP]),
      stateByZip: new Map([["28269", "NC"]]),
      caps: { maxNewGroupsPerNight: 1, maxFetchesPerChainPerNight: 10 },
    };
    const waiting = plan(shared);
    expect(waiting.find((item) => item.chain === "food-lion")).toMatchObject({
      action: "skip",
      reason: "waiting for approval",
      outsideState: "NC",
      failLoud: false,
    });
    const approved = plan({
      ...shared,
      approvedZipCodes: new Set(["28269"]),
    });
    expect(fetches(approved, "food-lion")).toMatchObject([
      {
        groupKey: "content:charlotte",
        zipCode: "28269",
        storeIds: ["food-lion-28269"],
        newGroup: true,
      },
    ]);
  });

  it("prices Virginia stores when Charlotte shares their ad and is not approved", async () => {
    const evidenceWeek = "2026-12-16";
    const evidenceAt = "2026-12-17T12:00:00.000Z";
    const vaZips = [ANCHOR_ZIP, "23111", "23220"] as const;
    const chains = [
      ["aldi", "content:aldi-same"],
      ["dollar-general", "content:dg-same"],
      ["food-lion", "content:fl-same"],
    ] as const;
    const stores: AdGroupStore[] = [];
    const savedRows: SavedAdGroupRow[] = [];
    for (const [chain, groupKey] of chains) {
      for (const zipCode of vaZips) {
        stores.push(store(`${chain}-${zipCode}`, chain, [zipCode]));
        savedRows.push(
          row(chain, zipCode, "same", groupKey, {
            adWeek: evidenceWeek,
            checkedAt: evidenceAt,
          }),
        );
      }
      stores.push(store(`${chain}-28269`, chain, ["28269"]));
      savedRows.push(
        row(chain, "28269", "same", groupKey, {
          adWeek: evidenceWeek,
          checkedAt: evidenceAt,
        }),
      );
    }
    stores.push(store("aldi-bridge", "aldi", [ANCHOR_ZIP, "28269"]));
    const shared = {
      now: new Date(evidenceAt),
      currentAdWeek: evidenceWeek,
      pricedZipCodes: new Set<string>(vaZips),
      stateByZip: new Map([["28269", "NC"]]),
      stores,
      savedRows,
    };
    const items = plan(shared);

    for (const [chain, groupKey] of chains) {
      const vaIds = vaZips.map((zipCode) => `${chain}-${zipCode}`);
      const fetch = fetches(items, chain);
      expect(fetch).toHaveLength(1);
      expect(fetch[0]).toMatchObject({
        groupKey,
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        zipCode: ANCHOR_ZIP,
        anchorLabel: ANCHOR_ZIP,
        newGroup: false,
        graduated: true,
        failLoud: true,
        action: "fetch",
      });
      expect(fetch[0]?.zipCode).not.toBe("28269");
      expect(fetch[0]?.storeIds).toEqual(
        chain === "aldi" ? [...vaIds, "aldi-bridge"] : vaIds,
      );
      expect(fetch[0]?.storeIds).not.toContain(`${chain}-28269`);
      expect(items.find((item) => item.chain === chain && item.reason === "waiting for approval")).toMatchObject({
        action: "skip",
        groupKey: `approval:${groupKey}`,
        storeIds: [`${chain}-28269`],
        outsideState: "NC",
        failLoud: false,
        kind: "approval",
      });
    }
    expect(
      shouldFailWeeklyAdIngestExit({
        results: [{ status: "error", chain: "aldi", failLoud: fetches(items, "aldi")[0]?.failLoud }],
        syncSummaries: [],
      }),
    ).toBe(true);

    const calls: string[] = [];
    const writes: string[][] = [];
    await executeWeeklyAdGroupPlan({
      plan: items,
      stores: items.flatMap((item) => item.storeIds.map((id) => ({ id, name: id, chain: item.chain }))),
      ingest: async (item) => {
        calls.push(`${item.chain}:${item.groupKey}@${item.zipCode}`);
        return liveResult(item.chain);
      },
      syncStores: async (item) => {
        writes.push(item.storeIds);
        return item.storeIds.map((storeId) => ({
          chain: item.chain as "aldi",
          storeId,
          syncedCount: 1,
          skippedCount: 0,
          failedCount: 0,
          retrievalMode: "live" as const,
          message: "synced",
        }));
      },
    });
    expect(calls).toEqual([
      "aldi:content:aldi-same@23005",
      "dollar-general:content:dg-same@23005",
      "food-lion:content:fl-same@23005",
    ]);
    expect(writes.flat()).not.toContain("aldi-28269");
    expect(writes.flat()).not.toContain("dollar-general-28269");
    expect(writes.flat()).not.toContain("food-lion-28269");
    expect(writes[0]).toContain("aldi-23005");

    const approved = plan({
      ...shared,
      approvedZipCodes: new Set(["28269"]),
    });
    expect(approved.some((item) => item.reason === "waiting for approval")).toBe(false);
    for (const [chain, groupKey] of chains) {
      const fetch = fetches(approved, chain);
      expect(fetch).toHaveLength(1);
      expect(fetch[0]).toMatchObject({
        groupKey,
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        zipCode: ANCHOR_ZIP,
        anchorLabel: ANCHOR_ZIP,
        failLoud: true,
        graduated: true,
      });
      expect(fetch[0]?.storeIds).toContain(`${chain}-28269`);
      expect(fetch[0]?.zipCode).not.toBe("28269");
    }
  });

  it("anchors the remaining stores on a priced ZIP when an unapproved ZIP sorts first", () => {
    const items = plan({
      stateByZip: new Map([["10001", "NY"]]),
      stores: [
        store("aldi-23220", "aldi", ["23220"]),
        store("aldi-10001", "aldi", ["10001"]),
      ],
      savedRows: [
        row("aldi", "23220", "different", "content:other"),
        row("aldi", "10001", "same", "content:other"),
      ],
    });
    expect(fetches(items, "aldi")).toEqual([
      expect.objectContaining({
        groupKey: "content:other",
        hashGroupKey: "content:other",
        zipCode: "23220",
        anchorLabel: "23220",
        storeIds: ["aldi-23220"],
      }),
    ]);
    expect(items.find((item) => item.reason === "waiting for approval")).toMatchObject({
      storeIds: ["aldi-10001"],
      outsideState: "NY",
      action: "skip",
    });
  });

  it("keeps the adapter store as the anchor when a blocked store shares its page group", () => {
    const items = plan({
      nightlyAnchorStoreIdByChain: new Map([["publix", "publix-1588"]]),
      pricedZipCodes: new Set([ANCHOR_ZIP, "23059"]),
      stateByZip: new Map([["28269", "NC"]]),
      stores: [
        store("publix-1588", "publix", ["23059"]),
        store("publix-28269", "publix", ["28269"]),
      ],
      savedRows: [
        row("publix", "23059", "same", "content:publix-1588", {
          mode: "store_page",
          storeId: "publix-1588",
        }),
        row("publix", "28269", "same", "content:publix-1588", {
          mode: "store_page",
          storeId: "publix-28269",
        }),
      ],
    });
    expect(fetches(items, "publix")).toEqual([
      expect.objectContaining({
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        anchorStoreId: "publix-1588",
        zipCode: ANCHOR_ZIP,
        storeIds: ["publix-1588"],
        newGroup: false,
        graduated: true,
        failLoud: true,
      }),
    ]);
    expect(items.find((item) => item.reason === "waiting for approval")).toMatchObject({
      storeIds: ["publix-28269"],
      outsideState: "NC",
      action: "skip",
      failLoud: false,
    });
  });

  it("does not keep a store-page group as the anchor after its adapter store is waiting", () => {
    const items = plan({
      nightlyAnchorStoreIdByChain: new Map([["publix", "publix-28269"]]),
      stateByZip: new Map([["28269", "NC"]]),
      stores: [
        store("publix-28269", "publix", ["28269"]),
        store("publix-23005", "publix", [ANCHOR_ZIP]),
      ],
      savedRows: [
        row("publix", "28269", "same", "content:publix-28269", {
          mode: "store_page",
          storeId: "publix-28269",
        }),
        row("publix", ANCHOR_ZIP, "same", "content:publix-28269", {
          mode: "store_page",
          storeId: "publix-23005",
        }),
      ],
    });
    expect(fetches(items, "publix")).toEqual([
      expect.objectContaining({
        groupKey: "content:publix-28269",
        hashGroupKey: "content:publix-28269",
        zipCode: ANCHOR_ZIP,
        storeIds: ["publix-23005"],
        newGroup: true,
        failLoud: false,
      }),
    ]);
    expect(fetches(items, "publix")[0]?.zipCode).not.toBe("28269");
    expect(items.find((item) => item.reason === "waiting for approval")).toMatchObject({
      storeIds: ["publix-28269"],
      outsideState: "NC",
      action: "skip",
    });
  });

  it("copies the anchor fetch onto an unconfirmed ZIP inside the cluster only", () => {
    const items = plan({
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-23059", "aldi", ["23059"]),
        store("aldi-far", "aldi", ["28205"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
        row("aldi", "23059", "unconfirmed", null),
        row("aldi", "28205", "unconfirmed", null),
      ],
    });
    const fetch = fetches(items, "aldi").find((item) => item.groupKey === "content:8251856");
    const copy = items.find((item) => item.chain === "aldi" && item.action === "copy");
    expect(fetch?.storeIds).toEqual(["aldi-23005"]);
    expect(copy?.storeIds).toEqual(["aldi-23059"]);
    expect(writtenIds(items)).not.toContain("aldi-far");
  });

  it("treats a check older than eight days as unconfirmed and falls back to the anchor copy", () => {
    const stale = new Date(NOW.getTime() - 9 * 24 * 60 * 60 * 1000).toISOString();
    const items = plan({
      currentAdWeek: "2026-12-16",
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-23220", "aldi", ["23220"]),
        store("aldi-far", "aldi", ["28269"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856", {
          adWeek: WEEK,
          checkedAt: stale,
        }),
        row("aldi", "23220", "different", "content:8251855", {
          adWeek: WEEK,
          checkedAt: stale,
        }),
      ],
    });
    expect(fetches(items, "aldi")).toEqual([
      expect.objectContaining({
        groupKey: "unconfirmed",
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        zipCode: ANCHOR_ZIP,
        storeIds: ["aldi-23005", "aldi-23220"],
        newGroup: false,
        failLoud: true,
      }),
    ]);
    expect(writtenIds(items)).not.toContain("aldi-far");
  });

  it("skips a store claimed by two groups and does not write it on either fetch", () => {
    const items = plan({
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-both", "aldi", [ANCHOR_ZIP, "23220"]),
        store("aldi-23220", "aldi", ["23220"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
        row("aldi", "23220", "different", "content:8251855"),
      ],
    });
    expect(items.find((item) => item.anchorStoreId === "aldi-both")).toMatchObject({
      action: "skip",
      reason: "claimed by two groups",
    });
    expect(writtenIds(items)).not.toContain("aldi-both");
    expect(fetches(items, "aldi").map((item) => item.storeIds)).toEqual([
      ["aldi-23220"],
      ["aldi-23005"],
    ]);
  });

  it("includes Walmart in group planning and keeps Charlotte waiting for approval", () => {
    const items = plan({
      stores: [
        store("walmart-23005", "walmart", [ANCHOR_ZIP]),
        store("walmart-28269", "walmart", ["28269"]),
      ],
      savedRows: [
        row("walmart", ANCHOR_ZIP, "same", "content:walmart-va"),
        row("walmart", "28269", "same", "content:walmart-va"),
      ],
      pricedZipCodes: new Set([ANCHOR_ZIP, "23111"]),
      stateByZip: new Map([["28269", "NC"]]),
    });
    expect(fetches(items, "walmart")).toMatchObject([
      {
        action: "fetch",
        storeIds: ["walmart-23005"],
      },
    ]);
    expect(items.find((item) => item.storeIds.includes("walmart-28269"))).toMatchObject({
      action: "skip",
      reason: "waiting for approval",
      outsideState: "NC",
    });
    expect(items.some((item) => item.reason === "parked" && item.chain === "walmart")).toBe(
      false,
    );
  });

  it("starts a new Walmart group fail-soft until three priced nights", () => {
    const items = plan({
      stores: [store("walmart-23220", "walmart", ["23220"])],
      savedRows: [row("walmart", "23220", "different", "content:walmart-new")],
      pricedZipCodes: new Set([ANCHOR_ZIP, "23220"]),
    });
    expect(fetches(items, "walmart")[0]).toMatchObject({
      newGroup: true,
      failLoud: false,
      graduated: false,
    });
    expect(
      shouldFailWeeklyAdIngestExit({
        results: [{ status: "error", chain: "walmart", failLoud: false }],
        syncSummaries: [],
        membership: FIXTURE_CHAIN_MEMBERSHIP,
      }),
    ).toBe(false);
  });

  it("does not fetch a parked Target and does not fail the night", () => {
    const items = plan({
      stores: [store("target-1", "target", [ANCHOR_ZIP]), store("target-2", "target", ["23111"])],
      savedRows: [
        row("target", ANCHOR_ZIP, "unconfirmed", null, {
          mode: "store_promotions",
          storeId: "target-1",
        }),
      ],
    });
    expect(items.filter((item) => item.chain === "target")).toEqual([
      expect.objectContaining({
        action: "skip",
        reason: "parked",
        failLoud: false,
      }),
    ]);
    expect(fetches(items, "target")).toEqual([]);
    expect(
      shouldFailWeeklyAdIngestExit({
        results: [{ status: "error", chain: "target", failLoud: false }],
        syncSummaries: [],
        membership: FIXTURE_CHAIN_MEMBERSHIP,
      }),
    ).toBe(false);
  });

  it("never prices a duplicate or hidden store", () => {
    const items = plan({
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-duplicate", "aldi", [ANCHOR_ZIP], { writable: false }),
      ],
      savedRows: [row("aldi", ANCHOR_ZIP, "same", "content:8251856")],
    });
    expect(writtenIds(items)).toEqual(["aldi-23005"]);
    expect(items.find((item) => item.kind === "duplicate")?.reason).toBe("duplicate or hidden");
  });

  it("still fails the night when the existing anchor group errors", () => {
    const items = plan({
      stores: [store("aldi-23005", "aldi", [ANCHOR_ZIP])],
      savedRows: [row("aldi", ANCHOR_ZIP, "same", "content:8251856")],
    });
    const anchor = items.find((item) => item.groupKey === "content:8251856");
    expect(anchor?.failLoud).toBe(true);
    expect(
      shouldFailWeeklyAdIngestExit({
        results: [{ status: "error", chain: "aldi", failLoud: anchor?.failLoud }],
        syncSummaries: [{ failedCount: 0, chain: "aldi", failLoud: anchor?.failLoud }],
      }),
    ).toBe(true);
    expect(
      shouldFailWeeklyAdIngestExit({
        results: [{ status: "error", chain: "aldi", failLoud: false }],
        syncSummaries: [{ failedCount: 1, chain: "aldi", failLoud: false }],
      }),
    ).toBe(false);
  });

  it("does not fetch a missing ad and reports it", () => {
    const items = plan({
      stores: [
        store("lidl-23005", "lidl", [ANCHOR_ZIP]),
        store("lidl-missing", "lidl", ["23111"]),
      ],
      savedRows: [
        row("lidl", ANCHOR_ZIP, "same", "content:lidl"),
        row("lidl", "23111", "missing", null),
      ],
    });
    expect(items.find((item) => item.kind === "missing")).toMatchObject({
      action: "skip",
      reason: "missing",
      storeIds: ["lidl-missing"],
    });
    expect(writtenIds(items)).toEqual(["lidl-23005"]);
  });

  it("fetches a Publix group from its anchor store and a Whole Foods group from one store", () => {
    const items = plan({
      stores: [
        store("publix-1566", "publix", [ANCHOR_ZIP]),
        store("publix-other", "publix", ["23111"]),
        store("whole-foods-1", "whole-foods", [ANCHOR_ZIP]),
        store("whole-foods-2", "whole-foods", ["23111"]),
      ],
      savedRows: [
        row("publix", ANCHOR_ZIP, "same", "content:publix-1566", {
          mode: "store_page",
          storeId: "publix-1566",
        }),
        row("publix", "23111", "same", "content:publix-1566", {
          mode: "store_page",
          storeId: "publix-other",
        }),
        row("whole-foods", ANCHOR_ZIP, "same", "content:whole-foods-1", {
          mode: "store_promotions",
          storeId: "whole-foods-1",
        }),
        row("whole-foods", "23111", "same", "content:whole-foods-1", {
          mode: "store_promotions",
          storeId: "whole-foods-2",
        }),
      ],
    });
    expect(fetches(items, "publix")).toEqual([
      expect.objectContaining({
        anchorStoreId: "publix-1566",
        zipCode: ANCHOR_ZIP,
        storeIds: ["publix-1566", "publix-other"],
      }),
    ]);
    expect(fetches(items, "whole-foods")).toEqual([
      expect.objectContaining({
        anchorStoreId: "whole-foods-1",
        storeIds: ["whole-foods-1", "whole-foods-2"],
      }),
    ]);
  });

  it("keeps the store the adapter already fetches as the anchor group on the first night", () => {
    const items = plan({
      nightlyAnchorStoreIdByChain: new Map([
        ["publix", "publix-1588"],
        ["whole-foods", "whole-foods-10257"],
      ]),
      pricedZipCodes: new Set([ANCHOR_ZIP, "23220", "23059", "23116", "23233", "23294"]),
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-23220", "aldi", ["23220"]),
        store("publix-1588", "publix", ["23059"]),
        store("publix-1626", "publix", ["23116"]),
        store("whole-foods-10257", "whole-foods", ["23233"]),
        store("whole-foods-10598", "whole-foods", ["23294"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
        row("aldi", "23220", "different", "content:8251855"),
        row("publix", "23059", "same", "content:publix-1588", {
          mode: "store_page",
          storeId: "publix-1588",
        }),
        row("publix", "23116", "same", "content:publix-1588", {
          mode: "store_page",
          storeId: "publix-1626",
        }),
        row("whole-foods", "23233", "same", "content:whole-foods-10257", {
          mode: "store_promotions",
          storeId: "whole-foods-10257",
        }),
        row("whole-foods", "23294", "same", "content:whole-foods-10257", {
          mode: "store_promotions",
          storeId: "whole-foods-10598",
        }),
      ],
    });

    expect(items.filter((item) => item.newGroup).map((item) => `${item.chain}|${item.groupKey}`)).toEqual([
      "aldi|content:8251855",
    ]);
    expect(items.filter((item) => item.reason === "not fetched this night")).toEqual([]);
    expect(fetches(items, "aldi").find((item) => item.groupKey === "content:8251856")).toMatchObject({
      hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
      newGroup: false,
      failLoud: true,
    });
    expect(fetches(items, "publix")).toEqual([
      expect.objectContaining({
        groupKey: "content:publix-1588",
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        anchorStoreId: "publix-1588",
        zipCode: ANCHOR_ZIP,
        newGroup: false,
        graduated: true,
        failLoud: true,
        storeIds: ["publix-1588", "publix-1626"],
      }),
    ]);
    expect(fetches(items, "whole-foods")).toEqual([
      expect.objectContaining({
        groupKey: "content:whole-foods-10257",
        hashGroupKey: ANCHOR_FLYER_HASH_GROUP,
        anchorStoreId: "whole-foods-10257",
        zipCode: ANCHOR_ZIP,
        newGroup: false,
        graduated: true,
        failLoud: true,
        storeIds: ["whole-foods-10257", "whole-foods-10598"],
      }),
    ]);
    expect(fetches(items, "aldi").find((item) => item.groupKey === "content:8251855")).toMatchObject({
      hashGroupKey: "content:8251855",
      newGroup: true,
      failLoud: false,
      action: "fetch",
    });
  });

  it("formats the night detail line and the morning sentences", () => {
    expect(
      formatWeeklyAdGroupDetailLine("aldi", [
        {
          groupKey: "content:8251856",
          anchorLabel: ANCHOR_ZIP,
          storeIds: ["a", "b"],
          action: "fetch",
          reason: null,
        },
        {
          groupKey: "content:8251855",
          anchorLabel: "23220",
          storeIds: ["c"],
          action: "fetch",
          reason: null,
        },
      ], new Map([
        ["content:8251856", 40],
        ["content:8251855", 12],
      ])),
    ).toBe(
      "[aldi] detail — group content:8251856 anchor 23005 stores 2 fetched rows 40; group content:8251855 anchor 23220 stores 1 fetched rows 12",
    );
    expect(
      morningAdGroupSentence({
        displayName: "Aldi",
        groups: [
          {
            groupKey: "content:8251856",
            action: "fetch",
            reason: null,
            storeCount: 9,
            pricedStoreCount: 9,
            outsideState: null,
            kind: "content",
          },
          {
            groupKey: "content:8251855",
            action: "fetch",
            reason: null,
            storeCount: 2,
            pricedStoreCount: 2,
            outsideState: null,
            kind: "content",
          },
        ],
      }),
    ).toBe("Aldi: 2 ad groups, 11 of 11 stores priced");
    expect(
      morningAdGroupSentence({
        displayName: "Aldi",
        groups: [
          {
            groupKey: "content:aldi-same",
            action: "fetch",
            reason: null,
            storeCount: 11,
            pricedStoreCount: 11,
            outsideState: null,
            kind: "content",
          },
          {
            groupKey: "approval:content:aldi-same",
            action: "skip",
            reason: "waiting for approval",
            storeCount: 1,
            pricedStoreCount: 0,
            outsideState: "NC",
            kind: "approval",
          },
        ],
      }),
    ).toBe("Aldi: 1 ad group, 11 of 11 stores priced; 1 store waiting for approval (NC)");
    expect(
      morningAdGroupSentence({
        displayName: "Food Lion",
        groups: [
          {
            groupKey: "content:va",
            action: "fetch",
            reason: null,
            storeCount: 4,
            pricedStoreCount: 4,
            outsideState: null,
            kind: "content",
          },
          {
            groupKey: "approval:content:charlotte",
            action: "skip",
            reason: "waiting for approval",
            storeCount: 3,
            pricedStoreCount: 0,
            outsideState: "NC",
            kind: "approval",
          },
        ],
      }),
    ).toBe("Food Lion: 1 ad group, 4 of 4 stores priced; 3 stores waiting for approval (NC)");
    expect(
      morningAdGroupSentence({
        displayName: "Walmart",
        groups: [
          {
            groupKey: "content:walmart-va",
            action: "fetch",
            reason: null,
            storeCount: 11,
            pricedStoreCount: 11,
            outsideState: null,
            kind: "content",
          },
        ],
      }),
    ).toBe("Walmart: 1 ad group, 11 of 11 stores priced");
    expect(
      morningAdGroupSentence({
        displayName: "Walmart",
        groups: [
          {
            groupKey: "missing",
            action: "skip",
            reason: "missing",
            storeCount: 11,
            pricedStoreCount: 0,
            outsideState: null,
            kind: "missing",
          },
        ],
      }),
    ).toBe(
      "Walmart: Flipp listed no flyer for any active ZIP last night (11 stores)",
    );
  });
});

describe("weekly-ad group execution", () => {
  it("calls the fetcher once per group and syncs rows only onto that group's stores", async () => {
    const items = plan({
      stores: [
        store("aldi-23005", "aldi", [ANCHOR_ZIP]),
        store("aldi-23220", "aldi", ["23220"]),
      ],
      savedRows: [
        row("aldi", ANCHOR_ZIP, "same", "content:8251856"),
        row("aldi", "23220", "different", "content:8251855"),
      ],
    });
    const calls: string[] = [];
    const writes: string[][] = [];
    await executeWeeklyAdGroupPlan({
      plan: items,
      stores: items.flatMap((item) =>
        item.storeIds.map((id) => ({ id, name: id, chain: item.chain })),
      ),
      ingest: async (item) => {
        calls.push(`${item.groupKey}@${item.zipCode}`);
        return liveResult(item.chain);
      },
      syncStores: async (item) => {
        writes.push(item.storeIds);
        return item.storeIds.map((storeId) => ({
          chain: "aldi" as const,
          storeId,
          syncedCount: 1,
          skippedCount: 0,
          failedCount: 0,
          retrievalMode: "live" as const,
          message: "synced",
        }));
      },
    });
    expect(calls).toEqual(["content:8251855@23220", "content:8251856@23005"]);
    expect(writes).toEqual([["aldi-23220"], ["aldi-23005"]]);
  });
});

function liveResult(chain: string): WeeklyAdIngestionResult {
  return {
    chain: chain as WeeklyAdIngestionResult["chain"],
    label: chain,
    status: "live",
    provenance: "weekly-ad-scrape",
    retrievalMode: "live",
    configured: true,
    fallbackUsed: false,
    offers: [],
    message: "ok",
    fetchedAt: NOW.toISOString(),
    termsNote: "directional",
  };
}
