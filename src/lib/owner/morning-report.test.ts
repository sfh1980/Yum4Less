import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyOutsideResultToMorningNote,
  datedOutsideCheckLine,
  isBeforeOutsideCheckCutoff,
  outsideCheckStillMissingLine,
  outsideCheckWhenLabel,
  outsideChecksAreReported,
  planOutsideCheckFollowUp,
  readOutsideCheckCutoff,
  chainPriceExceptionsInNote,
  coverageBaselineInNote,
  coverageDropNamesInNote,
  coverageHighBaseline,
  shopperWindowBaselineHigh,
  SHOPPER_WINDOW_BASELINE_KEY,
  formatRowsPerStoreCensus,
  thinPageNamesInNote,
  composeMissedMorningReport,
  composeMorningReport,
  newChainGraduationSentence,
  countConsecutiveRecipeImportMisses,
  morningZipAddsEnabled,
  describeRecipeImport,
  isDiscordWebhookUrl,
  isMorningZipAddDay,
  judgeLiveSite,
  judgeShopperProbeWithDinners,
  morningReportDate,
  pickMorningZipCandidates,
  previousMarkedShopperCensus,
  previousMorningReportDate,
  recipeImportDidNotFinish,
  rowsPerStoreInNote,
  describeAddSkipLine,
  type MorningChainPriceFact,
} from "@/lib/owner/morning-report";
import { GROCERY_FILE_STORE_SOURCE_MESSAGE } from "@/lib/grocery-file-store-source";
import { OSM_OVERPASS_DISABLED_MESSAGE } from "@/lib/osm-food-retail-discovery";

function priceChain(
  overrides: Partial<MorningChainPriceFact> & Pick<MorningChainPriceFact, "displayName">,
): MorningChainPriceFact {
  return {
    admittedStore: true,
    saleSource: true,
    freshOfficialCount: 0,
    freshFlyerCount: 1,
    ...overrides,
  };
}

const quiet = {
  weekday: "Monday",
  codeTests: "passed" as const,
  siteCheck: "passed" as const,
  lastNightOk: true,
  pricesFresh: true,
  addDay: true,
  addedZipCodes: [] as string[],
  addSkipped: null,
  addErrors: [] as string[],
  zipResults: [] as { zipCode: string; outcome: "dinners" }[],
  nearbyLeft: true,
  discordConfigured: true,
};

describe("morning report", () => {
  it("adds an info line when some chains re-saw the same flyer", () => {
    const note = composeMorningReport({
      ...quiet,
      unchangedAdLine: "2 chains' ads unchanged since 2026-12-28",
    });
    expect(note.body).toContain("2 chains' ads unchanged since 2026-12-28");
  });

  it("says a new chain is not priced yet and does not count it as a failed chain", () => {
    expect(
      newChainGraduationSentence({
        displayName: "Target",
        shopperRanked: true,
        priceGraduated: false,
        pricedGoodNights: 0,
      }),
    ).toBe("Target: not priced yet (new chain, 0 of 3 good nights)");
    const note = composeMorningReport({
      ...quiet,
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          shopperRanked: true,
          priceGraduated: true,
          pricedGoodNights: 3,
          freshFlyerCount: 4,
        }),
        priceChain({
          displayName: "Target",
          chainId: "target",
          shopperRanked: true,
          priceGraduated: false,
          pricedGoodNights: 0,
          freshOfficialCount: 0,
          freshFlyerCount: 0,
        }),
      ],
    });
    expect(note.body).toContain("Target: not priced yet (new chain, 0 of 3 good nights)");
    expect(note.body).toContain("All 1 chain has prices from the last day.");
    expect(note.body).not.toContain("Target has no prices");
    expect(note.needsAttention).toBe(false);
  });

  it("prints the same-ad line without asking for attention", () => {
    const note = composeMorningReport({
      ...quiet,
      sameAdLines: [
        "Same-ad check: Aldi: 3 ad groups (2 VA, 1 NC); same 20, different 8, missing 1, unconfirmed 4; 1 different id, same content.",
        "Walmart: a flyer is listed for at least one active ZIP.",
      ],
    });
    expect(note.body).toContain(
      "Same-ad check: Aldi: 3 ad groups (2 VA, 1 NC); same 20, different 8, missing 1, unconfirmed 4; 1 different id, same content.",
    );
    expect(note.body).toContain("Walmart: a flyer is listed for at least one active ZIP.");
    expect(note.needsAttention).toBe(false);
  });

  it("asks for attention when a same-ad rotation is overdue", () => {
    const note = composeMorningReport({
      ...quiet,
      sameAdLines: [
        "Same-ad check: Publix: 1 ad group (1 VA); same 1, different 0, missing 0, unconfirmed 2; 0 different id, same content; skipped publix-c; rotation: 2 of 3 stores checked in the last 3 changeovers; rotation overdue.",
      ],
    });
    expect(note.body).toContain(
      "rotation: 2 of 3 stores checked in the last 3 changeovers",
    );
    expect(note.needsAttention).toBe(true);
  });

  it("uses the New York calendar date", () => {
    expect(morningReportDate(new Date("2026-10-12T03:30:00Z"))).toBe("2026-10-11");
    expect(morningReportDate(new Date("2026-10-12T16:00:00Z"))).toBe("2026-10-12");
  });

  it("shows the last outside result before the cutoff and waits to send Discord once", () => {
    expect(readOutsideCheckCutoff({ NODE_ENV: "test" })).toEqual({ hour: 16, minute: 0 });
    expect(
      readOutsideCheckCutoff({ NODE_ENV: "test", YUM4LESS_OUTSIDE_CHECK_CUTOFF: "nope" }),
    ).toEqual({ hour: 16, minute: 0 });
    expect(isBeforeOutsideCheckCutoff(new Date("2026-10-29T19:59:00Z"))).toBe(true);
    expect(isBeforeOutsideCheckCutoff(new Date("2026-10-29T20:00:00Z"))).toBe(false);
    expect(outsideCheckWhenLabel("2026-10-29", "2026-10-28")).toBe("yesterday");
    expect(outsideCheckWhenLabel("2026-10-29", "2026-10-27")).toBe("2026-10-27");

    const pending = composeMorningReport({
      ...quiet,
      codeTests: "not_reported",
      siteCheck: "not_reported",
      outsideCheckPending: true,
      codeTestsLine: datedOutsideCheckLine("Code tests passed.", "yesterday"),
      siteCheckLine: datedOutsideCheckLine("The site answered from outside.", "yesterday"),
      addSkipped: "not-add-day",
    });
    expect(pending.needsAttention).toBe(false);
    expect(pending.body).toContain("Code tests passed (yesterday).");
    expect(pending.body).toContain("The site answered from outside (yesterday).");
    expect(pending.body).toContain("Nothing needs you.");
    const pendingFailure = composeMorningReport({
      ...quiet,
      codeTests: "not_reported",
      siteCheck: "not_reported",
      outsideCheckPending: true,
      codeTestsLine: datedOutsideCheckLine("Code tests failed.", "yesterday"),
      siteCheckLine: datedOutsideCheckLine(
        "The site did not answer from outside.",
        "yesterday",
      ),
      addSkipped: "not-add-day",
    });
    expect(pendingFailure.needsAttention).toBe(false);
    expect(outsideChecksAreReported("not_reported", "not_reported")).toBe(false);

    const late = composeMorningReport({
      ...quiet,
      codeTests: "not_reported",
      siteCheck: "not_reported",
      addSkipped: "not-add-day",
    });
    expect(late.needsAttention).toBe(true);
    expect(late.body).toContain("Code tests were not reported.");
    expect(late.body.endsWith("Needs you.")).toBe(true);

    const rewritten = applyOutsideResultToMorningNote(pending.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(rewritten.needsAttention).toBe(false);
    expect(rewritten.body).toContain("Code tests passed.");
    expect(rewritten.body).not.toContain("yesterday");
    expect(outsideChecksAreReported("passed", "passed")).toBe(true);
  });

  it("rewrites a missing outside check after the cutoff and sends one alert", () => {
    const pending = composeMorningReport({
      ...quiet,
      codeTests: "not_reported",
      siteCheck: "not_reported",
      outsideCheckPending: true,
      codeTestsLine: datedOutsideCheckLine("Code tests passed.", "yesterday"),
      siteCheckLine: datedOutsideCheckLine("The site answered from outside.", "yesterday"),
      addSkipped: "not-add-day",
    });
    const beforeCutoff = planOutsideCheckFollowUp({
      now: new Date("2026-10-29T19:59:00Z"),
      external: null,
      noteBody: pending.body,
      discordConfigured: true,
    });
    expect(beforeCutoff).toEqual({ action: "none", reason: "before-cutoff" });

    const arrived = planOutsideCheckFollowUp({
      now: new Date("2026-10-29T20:15:00Z"),
      external: { codeTests: "passed", siteCheck: "passed" },
      noteBody: pending.body,
      discordConfigured: true,
    });
    expect(arrived).toEqual({ action: "none", reason: "arrived" });

    const late = planOutsideCheckFollowUp({
      now: new Date("2026-10-29T20:15:00Z"),
      external: null,
      noteBody: pending.body,
      discordConfigured: true,
    });
    expect(late.action).toBe("alert");
    if (late.action !== "alert") {
      return;
    }
    expect(late.body).toContain("Code tests were not reported.");
    expect(late.body).toContain("The outside site check was not reported.");
    expect(late.body).toContain(outsideCheckStillMissingLine({ hour: 16, minute: 0 }));
    expect(late.body.endsWith("Needs you.")).toBe(true);
    expect(late.needsAttention).toBe(true);

    const second = planOutsideCheckFollowUp({
      now: new Date("2026-10-29T20:15:00Z"),
      external: null,
      noteBody: late.body,
      discordConfigured: true,
    });
    expect(second).toEqual({ action: "none", reason: "already-sent" });

    const arrivedLater = applyOutsideResultToMorningNote(late.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(arrivedLater.body).not.toContain("still missing");
    expect(arrivedLater.body).toContain("Code tests passed.");
    expect(arrivedLater.needsAttention).toBe(false);
  });

  it("schedules the outside-check follow-up at 4:15pm New York", () => {
    const crontab = readFileSync("docker/ingest/crontab", "utf8");
    expect(crontab).toContain(
      "15 16 * * * root . /etc/yum4less/ingest.env && cd /app && YUM4LESS_MORNING_REPORT=1 /usr/local/bin/npm run morning:outside-check",
    );
  });

  it("pauses morning ZIP adds only when the switch is 0", () => {
    expect(morningZipAddsEnabled({ NODE_ENV: "test" })).toBe(true);
    expect(morningZipAddsEnabled({ NODE_ENV: "test", YUM4LESS_MORNING_ZIP_ADDS: "1" })).toBe(
      true,
    );
    expect(morningZipAddsEnabled({ NODE_ENV: "test", YUM4LESS_MORNING_ZIP_ADDS: "0" })).toBe(
      false,
    );

    const paused = composeMorningReport({
      ...quiet,
      addDay: true,
      addSkipped: "paused",
    });
    expect(paused.body).toContain("Adds are paused.");
    expect(paused.body).not.toContain("No new areas today.");
    expect(paused.body).not.toContain("Added ");
    expect(paused.needsAttention).toBe(false);
    expect(
      describeAddSkipLine({
        addDay: true,
        addedCount: 0,
        addSkipped: "paused",
        addErrors: [],
      }),
    ).toBeNull();
  });

  it("adds ZIPs on even day numbers and skips the next day", () => {
    expect(isMorningZipAddDay("1970-01-01")).toBe(true);
    expect(isMorningZipAddDay("1970-01-02")).toBe(false);
    expect(isMorningZipAddDay("not-a-date")).toBe(false);
  });

  it("picks surrounding ZIPs in numeric order", () => {
    expect(
      pickMorningZipCandidates({
        zipCodes: ["23230", "23227", "nope", "23221", "23227"],
        activeZipCodes: new Set(["23220"]),
        alreadyAdded: new Set(["23221"]),
        limit: 2,
      }),
    ).toEqual(["23227", "23230"]);
  });

  it("treats a normal answer with no dinners as on the map only", () => {
    expect(
      judgeShopperProbeWithDinners({
        marketOk: true,
        storeCount: 2,
        rankOk: true,
        dinnerCount: 0,
      }),
    ).toBe("map-only");
    expect(
      judgeShopperProbeWithDinners({
        marketOk: true,
        storeCount: 2,
        rankOk: true,
        dinnerCount: 1,
      }),
    ).toBe("dinners");
    expect(
      judgeLiveSite({
        homeOk: true,
        faqOk: true,
        marketOk: true,
        storeCount: 1,
        rankOk: true,
      }),
    ).toBe("passed");
    expect(
      judgeLiveSite({
        homeOk: true,
        faqOk: true,
        marketOk: true,
        storeCount: 0,
        rankOk: false,
      }),
    ).toBe("failed");
  });

  it("lists every problem in one note and stays quiet on a good morning", () => {
    const good = composeMorningReport({
      ...quiet,
      addedZipCodes: ["23221", "23222", "23223"],
      zipResults: [
        { zipCode: "23219", outcome: "map-only" },
        { zipCode: "23224", outcome: "map-only" },
        { zipCode: "23225", outcome: "dinners" },
      ],
    });
    expect(good.needsAttention).toBe(false);
    expect(good.body).toContain("Code tests passed.");
    expect(good.body).toContain("Added 3 areas.");
    expect(good.body).toContain("2 are on the map only.");
    expect(good.body).toContain("1 showed dinners.");
    expect(good.body).toContain("Nothing needs you.");

    const late = applyOutsideResultToMorningNote(
      [
        "Thursday morning",
        "Code tests were not reported.",
        "The outside site check was not reported.",
        "Last night finished.",
        "Prices are from the last day.",
        "No new areas today.",
        "Discord was not sent. The morning webhook is not set.",
        "Needs you.",
      ].join("\n"),
      { codeTests: "passed", siteCheck: "passed", discordConfigured: true },
    );
    expect(late.needsAttention).toBe(false);
    expect(late.body).toContain("Code tests passed.");
    expect(late.body).toContain("The site answered from outside.");
    expect(late.body).not.toContain("webhook is not set");
    expect(late.body).toContain("Nothing needs you.");

    const bad = composeMorningReport({
      ...quiet,
      codeTests: "failed",
      siteCheck: "failed",
      lastNightOk: false,
      pricesFresh: false,
      addSkipped: "last-night",
      nearbyLeft: false,
    });
    expect(bad.needsAttention).toBe(true);
    expect(bad.body).toContain("Code tests failed.");
    expect(bad.body).toContain("The site did not answer from outside.");
    expect(bad.body).toContain("Last night did not finish.");
    expect(bad.body).toContain("No new areas were added.");
    expect(bad.body).toContain("add skipped: last night did not finish.");
    expect(bad.body).toContain("Prices are not from the last day.");
    expect(bad.body.endsWith("Needs you.")).toBe(true);
  });

  it("names a failed chain-price load and does not say prices are from the last day", () => {
    const failed = composeMorningReport({
      ...quiet,
      pricesFresh: true,
      chainPriceLoadFailedNames: ["Kroger", "Aldi"],
    });
    expect(failed.body).toContain("Kroger couldn't load.");
    expect(failed.body).toContain("Aldi couldn't load.");
    expect(failed.body).not.toContain("Prices are from the last day.");
    expect(failed.needsAttention).toBe(true);
    expect(failed.body.endsWith("Needs you.")).toBe(true);
  });

  it("puts the failing step and audit advisory on the code-tests line", () => {
    const failed = composeMorningReport({
      ...quiet,
      codeTests: "failed",
      codeTestsDetail: "Audit dependencies; js-yaml GHSA-2xrw-5p2q-h55j",
    });
    expect(failed.body).toContain(
      "Code tests failed: Audit dependencies; js-yaml GHSA-2xrw-5p2q-h55j.",
    );
    expect(failed.needsAttention).toBe(true);

    const rewritten = applyOutsideResultToMorningNote(
      [
        "Thursday morning",
        "Code tests were not reported.",
        "The outside site check was not reported.",
        "Last night finished.",
        "Prices are from the last day.",
        "No new areas today.",
        "Needs you.",
      ].join("\n"),
      {
        codeTests: "failed",
        siteCheck: "passed",
        discordConfigured: true,
        codeTestsDetail: "Audit dependencies; js-yaml GHSA-2xrw-5p2q-h55j",
        overrideLine: "Override check: js-yaml 4.3.2 (vulnerable GHSA-2xrw-5p2q-h55j, newer patch 4.3.3).",
      },
    );
    expect(rewritten.body).toContain(
      "Code tests failed: Audit dependencies; js-yaml GHSA-2xrw-5p2q-h55j.",
    );
    expect(rewritten.body).toContain("Override check: js-yaml 4.3.2");
    expect(rewritten.needsAttention).toBe(true);
  });

  it("says when nearby ZIPs run out and when the check itself did not run", () => {
    const empty = composeMorningReport({
      ...quiet,
      addSkipped: "none-left",
      nearbyLeft: false,
    });
    expect(empty.body).toContain("No surrounding areas are left to add.");
    expect(empty.body).toContain("add skipped: no areas left.");
    expect(empty.needsAttention).toBe(true);

    const cloudflare = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      cloudflare: { checked: true, tunnel: "connected", errorCount: 12 },
    });
    expect(cloudflare.body).toContain("Cloudflare saw 12 errors.");
    expect(cloudflare.body).not.toContain("That is more than usual.");
    expect(cloudflare.needsAttention).toBe(false);
    expect(cloudflare.body.endsWith("Nothing needs you.")).toBe(true);
    const kept = applyOutsideResultToMorningNote(cloudflare.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.body).toContain("Cloudflare saw 12 errors.");
    expect(kept.body).not.toContain("That is more than usual.");
    expect(kept.needsAttention).toBe(false);
    expect(kept.body.endsWith("Nothing needs you.")).toBe(true);

    const outage = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      cloudflare: { checked: true, tunnel: "connected", errorCount: 40 },
    });
    expect(outage.body).toContain("Cloudflare saw 40 errors.");
    expect(outage.body).toContain("That is more than usual.");
    expect(outage.needsAttention).toBe(true);
    const outageKept = applyOutsideResultToMorningNote(outage.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(outageKept.body).toContain("That is more than usual.");
    expect(outageKept.needsAttention).toBe(true);
    expect(outageKept.body.endsWith("Needs you.")).toBe(true);
    expect(composeMissedMorningReport("Tuesday").body).toContain(
      "The morning check did not run.",
    );
  });

  it("says store lookup was turned off without needing you", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      storeLookupTurnedOff: true,
    });
    expect(note.body).toContain(OSM_OVERPASS_DISABLED_MESSAGE);
    expect(note.needsAttention).toBe(false);
    expect(note.body.endsWith("Nothing needs you.")).toBe(true);

    const kept = applyOutsideResultToMorningNote(note.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.body).toContain(OSM_OVERPASS_DISABLED_MESSAGE);
    expect(kept.needsAttention).toBe(false);
    expect(kept.body.endsWith("Nothing needs you.")).toBe(true);
  });

  it("says stores come from the grocery file instead of lookup turned off", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      storeLookupTurnedOff: true,
      groceryFileIsStoreSource: true,
    });
    expect(note.body).toContain(GROCERY_FILE_STORE_SOURCE_MESSAGE);
    expect(note.body).not.toContain(OSM_OVERPASS_DISABLED_MESSAGE);
    expect(note.needsAttention).toBe(false);
    expect(note.body.endsWith("Nothing needs you.")).toBe(true);
  });

  it("names a missed recipe import without failing the night or needing you", () => {
    expect(
      recipeImportDidNotFinish([
        { kind: "themealdb-from-sales", status: "succeeded", lastError: "Recipe import did not finish." },
      ]),
    ).toBe(true);
    expect(
      recipeImportDidNotFinish([
        { kind: "themealdb-from-sales", status: "succeeded", lastError: null },
      ]),
    ).toBe(false);

    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      recipeImportFailed: true,
    });
    expect(note.body).toContain("Last night finished.");
    expect(note.body).toContain("Recipe import did not finish.");
    expect(note.needsAttention).toBe(false);
    expect(note.body.endsWith("Nothing needs you.")).toBe(true);
    expect(note.body).not.toContain("Recipe import has missed");
  });

  it("sets Needs you after the recipe import misses the configured mornings", () => {
    expect(
      countConsecutiveRecipeImportMisses([
        "Monday morning\nRecipe import did not finish.\nNothing needs you.",
        "Sunday morning\nRecipe import did not finish.\nNothing needs you.",
        "Saturday morning\nLast night finished.\nNothing needs you.",
      ]),
    ).toBe(2);

    const second = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      recipeImportFailed: true,
      recipeImportPriorMisses: 1,
      recipeImportNeedsYouAfter: 3,
    });
    expect(second.body).toContain("Recipe import did not finish.");
    expect(second.needsAttention).toBe(false);

    const third = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      recipeImportFailed: true,
      recipeImportPriorMisses: 2,
      recipeImportNeedsYouAfter: 3,
    });
    expect(third.body).toContain("Recipe import did not finish.");
    expect(third.body).toContain("Recipe import has missed 3 mornings.");
    expect(third.needsAttention).toBe(true);
    expect(describeRecipeImport({
      failedToday: false,
      priorConsecutiveMisses: 5,
      threshold: 3,
    }).needsAttention).toBe(false);

    const kept = applyOutsideResultToMorningNote(third.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.needsAttention).toBe(true);
    expect(kept.body).toContain("Recipe import has missed 3 mornings.");
  });

  it("imports every morning-report name this file calls", () => {
    const source = readFileSync("src/lib/owner/morning-report.test.ts", "utf8");
    const importEnd = source.indexOf("} from \"@/lib/owner/morning-report\"");
    const importBlock = source.slice(0, importEnd);
    const body = source.slice(importEnd);
    for (const name of [
      "previousMorningReportDate",
      "recipeImportDidNotFinish",
      "describeAddSkipLine",
      "describeRecipeImport",
      "composeMorningReport",
    ]) {
      if (body.includes(`${name}(`)) {
        expect(importBlock, name).toContain(name);
      }
    }
  });

  it("says why an add morning added nothing", () => {
    const census = composeMorningReport({
      ...quiet,
      addErrors: ["Surrounding areas could not be listed."],
    });
    expect(census.body).toContain("add skipped: Surrounding areas could not be listed.");
    expect(describeAddSkipLine({
      addDay: false,
      addedCount: 0,
      addSkipped: "not-add-day",
      addErrors: [],
    })).toBeNull();
    const offDay = composeMorningReport({
      ...quiet,
      addDay: false,
      addSkipped: "not-add-day",
    });
    expect(offDay.body).not.toContain("add skipped:");
  });

  it("prints one all-clear price line and lists only the chains that are missing", () => {
    const clear = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi" }),
        priceChain({ displayName: "Kroger", freshOfficialCount: 4, freshFlyerCount: 0 }),
      ],
      priorChainPriceExceptions: [],
    });
    expect(clear.needsAttention).toBe(false);
    expect(clear.body).toContain("All 2 chains have prices from the last day.");
    expect(clear.body).not.toContain("Prices are from the last day.");
    expect(clear.body).not.toContain("has no prices");

    const one = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi" }),
        priceChain({ displayName: "Lidl", freshFlyerCount: 0 }),
        priceChain({ displayName: "BJ's", admittedStore: false, freshFlyerCount: 0 }),
        priceChain({
          displayName: "Trader Joe's",
          saleSource: false,
          freshFlyerCount: 0,
        }),
      ],
      priorChainPriceExceptions: [],
    });
    expect(one.needsAttention).toBe(false);
    expect(one.body).toContain("Lidl has no prices from the last day.");
    expect(one.body).toContain("1 of 2 chains is missing prices from the last day.");
    expect(one.body).not.toContain("Aldi has no prices");
    expect(one.body).not.toContain("BJ's");
    expect(one.body).not.toContain("Trader Joe's");
    expect(one.body).toContain("Nothing needs you.");
  });

  it("keeps a parked chain with no prices off the failure lines", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      lastNightOk: true,
      chainPrices: [
        priceChain({ displayName: "Aldi", freshFlyerCount: 4, rowsPerStore: 10 }),
        priceChain({
          displayName: "Walmart",
          chainId: "walmart",
          shopperRanked: false,
          freshOfficialCount: 0,
          freshFlyerCount: 0,
          rowsPerStore: 1,
          priceMissReason: "fetch-failed",
          priceMissDetail: "blocked",
        }),
      ],
      priorChainPriceExceptions: ["Walmart"],
      previousRowsPerStore: { Aldi: 10, Walmart: 40 },
    });

    expect(note.body).toContain("Last night finished.");
    expect(note.body).toContain("Parked (map only): Walmart.");
    expect(note.body).toContain("All 1 chain has prices from the last day.");
    expect(note.body).not.toContain("missing prices");
    expect(note.body).not.toContain("down from");
    expect(note.body).not.toContain("did not finish");
    expect(note.body).not.toContain("flyer fetch failed");
    expect(note.body).toContain("Nothing needs you.");
    expect(note.needsAttention).toBe(false);
  });

  it("names a parked chain when its Flipp lookup finds offers again", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi", freshFlyerCount: 4 }),
        priceChain({
          displayName: "Walmart",
          chainId: "walmart",
          shopperRanked: true,
          priceGraduated: true,
          freshOfficialCount: 0,
          freshFlyerCount: 12,
          rowsPerStore: 2,
        }),
        priceChain({
          displayName: "Example Market",
          shopperRanked: false,
          freshOfficialCount: 0,
          freshFlyerCount: 3,
        }),
      ],
      previousRowsPerStore: { Walmart: 2 },
    });

    expect(note.body).toContain(
      "Example Market has a Flipp ad again — consider turning it back on.",
    );
    expect(note.body).not.toContain(
      "Walmart has a Flipp ad again — consider turning it back on.",
    );
    expect(note.body).not.toContain("Parked (map only)");
    expect(note.body).toContain("All 2 chains have prices from the last day.");
    expect(note.body).not.toContain("down from");
    expect(note.needsAttention).toBe(false);
  });

  it("names a parked store-locator chain when the same-ad check resolves stores again", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi", freshFlyerCount: 4 }),
        priceChain({
          displayName: "Target",
          chainId: "target",
          shopperRanked: false,
          freshOfficialCount: 0,
          freshFlyerCount: 0,
          storeLocatorResolved: true,
        }),
      ],
    });

    expect(note.body).toContain(
      "Target resolves stores again — consider turning it back on.",
    );
    expect(note.body).not.toContain("Parked (map only)");
    expect(note.needsAttention).toBe(false);
  });

  it("prints last night's ad-group lines without asking for attention", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [priceChain({ displayName: "Aldi", freshFlyerCount: 4 })],
      adGroupLines: [
        "Aldi: 2 ad groups, 11 of 11 stores priced",
        "Food Lion: 1 ad group, 4 of 4 stores priced; 3 stores waiting for approval (NC)",
      ],
    });

    expect(note.body).toContain("Aldi: 2 ad groups, 11 of 11 stores priced");
    expect(note.body).toContain(
      "Food Lion: 1 ad group, 4 of 4 stores priced; 3 stores waiting for approval (NC)",
    );
    expect(note.needsAttention).toBe(false);
  });

  it("shows an active Walmart like the other chains", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi", freshFlyerCount: 4 }),
        priceChain({
          displayName: "Walmart",
          chainId: "walmart",
          shopperRanked: true,
          priceGraduated: false,
          pricedGoodNights: 0,
          freshFlyerCount: 8,
        }),
      ],
      adGroupLines: ["Walmart: 1 ad group, 11 of 11 stores priced"],
    });

    expect(note.body).toContain("Walmart: 1 ad group, 11 of 11 stores priced");
    expect(note.body).toContain("Walmart: not priced yet (new chain, 0 of 3 good nights)");
    expect(note.body).not.toContain("consider turning it back on");
    expect(note.body).not.toContain("Parked (map only): Walmart");
  });

  it("marks Needs you when a ranked chain has no flyer listed", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Aldi", freshFlyerCount: 4 }),
        priceChain({
          displayName: "Walmart",
          chainId: "walmart",
          shopperRanked: true,
          priceGraduated: false,
          pricedGoodNights: 0,
          freshFlyerCount: 0,
        }),
      ],
      adGroupLines: [
        "Walmart: Flipp listed no flyer for any active ZIP last night (11 stores)",
      ],
    });

    expect(note.body).toContain(
      "Walmart: Flipp listed no flyer for any active ZIP last night (11 stores)",
    );
    expect(note.body).toContain("Needs you.");
    expect(note.body).not.toContain("consider turning it back on");
    expect(note.needsAttention).toBe(true);
  });

  it("stays quiet when Kroger's official rows are fresh and the flyer is not", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Kroger",
          freshOfficialCount: 12,
          freshFlyerCount: 0,
        }),
      ],
      priorChainPriceExceptions: ["Kroger"],
    });
    expect(note.needsAttention).toBe(false);
    expect(note.body).toContain("All 1 chain has prices from the last day.");
    expect(note.body).not.toContain("Kroger has no prices");
  });

  it("treats the first missing morning as information and the next as Needs you", () => {
    const chains = [
      priceChain({ displayName: "Aldi", freshFlyerCount: 0 }),
      priceChain({ displayName: "Food Lion" }),
    ];
    const first = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
    });
    expect(first.needsAttention).toBe(false);
    expect(first.body).toContain("Aldi has no prices from the last day.");
    expect(first.body).toContain("1 of 2 chains is missing prices from the last day.");
    expect(first.body).not.toContain("again");
    expect(first.body).toContain("Nothing needs you.");

    const noPrior = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: null,
    });
    expect(noPrior.needsAttention).toBe(false);
    expect(noPrior.body).not.toContain("again");
    expect(noPrior.body).toContain("Nothing needs you.");

    const second = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: chainPriceExceptionsInNote(first.body),
    });
    expect(second.needsAttention).toBe(true);
    expect(second.body).toContain(
      "1 of 2 chains is missing prices from the last day again.",
    );
    expect(second.body.endsWith("Needs you.")).toBe(true);

    const kept = applyOutsideResultToMorningNote(second.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.needsAttention).toBe(true);
    expect(kept.body.endsWith("Needs you.")).toBe(true);

    const unpublished = [
      priceChain({
        displayName: "Whole Foods",
        freshFlyerCount: 0,
        priceMissReason: "flyer-not-published",
      }),
      priceChain({ displayName: "Food Lion" }),
    ];
    const firstUnpublished = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: unpublished,
      priorChainPriceExceptions: [],
    });
    expect(firstUnpublished.needsAttention).toBe(false);
    expect(firstUnpublished.body).toContain("Whole Foods flyer not yet published.");
    expect(firstUnpublished.body).not.toContain("Whole Foods has no prices");
    expect(firstUnpublished.body).toContain("Nothing needs you.");

    const secondUnpublished = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: unpublished,
      priorChainPriceExceptions: chainPriceExceptionsInNote(firstUnpublished.body),
    });
    expect(chainPriceExceptionsInNote(firstUnpublished.body)).toEqual(["Whole Foods"]);
    expect(secondUnpublished.needsAttention).toBe(true);
    expect(secondUnpublished.body).toContain("Whole Foods flyer not yet published.");
    expect(secondUnpublished.body).toContain(
      "1 of 2 chains is missing prices from the last day again.",
    );
    expect(secondUnpublished.body.endsWith("Needs you.")).toBe(true);

    const stillInformation = applyOutsideResultToMorningNote(first.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(stillInformation.needsAttention).toBe(false);
    expect(previousMorningReportDate("2026-10-27")).toBe("2026-10-26");
  });

  it("says when rows per store fall under half, and Needs you on the second morning", () => {
    const chains = [
      priceChain({ displayName: "Aldi", freshFlyerCount: 440, rowsPerStore: 40 }),
      priceChain({
        displayName: "Publix",
        freshFlyerCount: 264,
        rowsPerStore: 24,
        priceMissReason: "thin-page",
      }),
    ];
    const first = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      previousRowsPerStore: { Aldi: 40, Publix: 132 },
      priorCoverageDropNames: [],
    });
    expect(first.needsAttention).toBe(false);
    expect(first.body).toContain("All 2 chains have prices from the last day.");
    expect(first.body).toContain("Publix has 24 rows per store, down from 132.");
    expect(first.body).toContain("Publix weekly ad page was thin.");
    expect(first.body).toContain("Rows per store: Aldi 40, Publix 24.");
    expect(first.body).not.toContain("Price rows per store are down again.");
    expect(first.body).toContain("Nothing needs you.");
    expect(rowsPerStoreInNote(first.body)).toEqual({ Aldi: 40, Publix: 24 });
    expect(coverageDropNamesInNote(first.body)).toEqual(["Publix"]);

    const second = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      previousRowsPerStore: coverageBaselineInNote(first.body),
      priorCoverageDropNames: coverageDropNamesInNote(first.body),
    });
    expect(coverageBaselineInNote(first.body)?.Publix).toBe(132);
    expect(second.needsAttention).toBe(true);
    expect(second.body).toContain("Publix has 24 rows per store, down from 132.");
    expect(second.body).toContain("Price rows per store are down again.");
    expect(second.body.endsWith("Needs you.")).toBe(true);

    const kept = applyOutsideResultToMorningNote(second.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.needsAttention).toBe(true);
    expect(kept.body).toContain("Publix has 24 rows per store, down from 132.");

    const held = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Publix", freshFlyerCount: 880, rowsPerStore: 80 }),
      ],
      priorChainPriceExceptions: [],
      previousRowsPerStore: { Publix: 132 },
      priorCoverageDropNames: [],
    });
    expect(held.body).not.toContain("down from");
    expect(held.needsAttention).toBe(false);
  });

  it("sets Needs you on the second thin morning and clears it when the page is not thin", () => {
    const thin = [
      priceChain({
        displayName: "Publix",
        freshFlyerCount: 605,
        rowsPerStore: 55,
        priceMissReason: "thin-page",
      }),
    ];
    const first = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: thin,
      priorChainPriceExceptions: [],
      priorThinPageNames: [],
    });
    expect(first.needsAttention).toBe(false);
    expect(first.body).toContain("Publix weekly ad page was thin.");
    expect(first.body).not.toContain("thin again");
    expect(first.body).toContain("Nothing needs you.");

    const second = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: thin,
      priorChainPriceExceptions: [],
      priorThinPageNames: thinPageNamesInNote(first.body),
    });
    expect(thinPageNamesInNote(first.body)).toEqual(["Publix"]);
    expect(second.needsAttention).toBe(true);
    expect(second.body).toContain("Publix weekly ad page was thin again.");
    expect(second.body.endsWith("Needs you.")).toBe(true);

    const kept = applyOutsideResultToMorningNote(second.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.needsAttention).toBe(true);

    const cleared = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Publix", freshFlyerCount: 1452, rowsPerStore: 132 }),
      ],
      priorChainPriceExceptions: [],
      priorThinPageNames: ["Publix"],
    });
    expect(cleared.body).not.toContain("weekly ad page was thin");
    expect(cleared.needsAttention).toBe(false);
    expect(cleared.body).toContain("Nothing needs you.");
  });

  it("puts the harvest reason on the thin line and still reads the chain name", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          freshFlyerCount: 374,
          rowsPerStore: 34,
          priceMissReason: "thin-page",
          thinReason: "saved 39 cards but the bogo page showed 225",
        }),
      ],
      priorChainPriceExceptions: [],
      priorThinPageNames: [],
    });
    expect(note.body).toContain(
      "Publix weekly ad page was thin. saved 39 cards but the bogo page showed 225",
    );
    expect(thinPageNamesInNote(note.body)).toEqual(["Publix"]);
    expect(note.needsAttention).toBe(false);
    expect(note.body).toContain("Nothing needs you.");
  });

  it("names the chain and a short reason when the flyer fetch failed", () => {
    const note = composeMorningReport({
      ...quiet,
      lastNightOk: false,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          freshFlyerCount: 10,
          rowsPerStore: 10,
          priceMissReason: "fetch-failed",
          priceMissDetail: "the page timed out",
        }),
      ],
      priorChainPriceExceptions: [],
    });
    expect(note.body).toContain("Last night did not finish.");
    expect(note.body).toContain("Publix flyer fetch failed. the page timed out");
    expect(note.body).not.toContain("https://");
    expect(note.body).not.toContain("store id");
  });

  it("flags a shopper-row drop against yesterday's marked census and stays quiet otherwise", () => {
    const chains = [
      priceChain({
        displayName: "Publix",
        chainId: "publix",
        freshFlyerCount: 374,
        rowsPerStore: 34,
        shopperRanked: true,
      }),
    ];
    const marked = { Publix: 73, [SHOPPER_WINDOW_BASELINE_KEY]: 1 };
    const dropped = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      previousMorningRowsPerStore: marked,
    });
    expect(dropped.body).toContain("Publix fell from 73 to 34 rows per store.");
    expect(dropped.needsAttention).toBe(true);
    expect(dropped.body.endsWith("Needs you.")).toBe(true);

    const small = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 660,
          rowsPerStore: 60,
          shopperRanked: true,
        }),
      ],
      priorChainPriceExceptions: [],
      previousMorningRowsPerStore: marked,
    });
    expect(small.body).not.toContain("fell from");
    expect(small.needsAttention).toBe(false);

    const firstMorning = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      previousMorningRowsPerStore: previousMarkedShopperCensus([{ Publix: 73 }]),
    });
    expect(firstMorning.body).not.toContain("fell from");
    expect(firstMorning.needsAttention).toBe(false);
    expect(previousMarkedShopperCensus([])).toBeNull();
  });

  it("flags a matched-ingredient drop when both nights have stats", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 374,
          rowsPerStore: 34,
          shopperRanked: true,
        }),
      ],
      priorChainPriceExceptions: [],
      matchedToday: { publix: 44 },
      matchedPrevious: { publix: 90 },
    });
    expect(note.body).toContain("Publix matched ingredients fell from 90 to 44.");
    expect(note.needsAttention).toBe(true);

    const kept = applyOutsideResultToMorningNote(note.body, {
      codeTests: "passed",
      siteCheck: "passed",
      discordConfigured: true,
    });
    expect(kept.needsAttention).toBe(true);

    const missing = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 374,
          rowsPerStore: 34,
          shopperRanked: true,
        }),
      ],
      priorChainPriceExceptions: [],
      matchedToday: { publix: 44 },
      matchedPrevious: null,
    });
    expect(missing.body).not.toContain("matched ingredients fell");
    expect(missing.needsAttention).toBe(false);
  });

  it("round-trips a rows-per-store line, including a chain name that contains a comma", () => {
    const counts = { Aldi: 41, "Food, Lion": 57, Publix: 55 };
    const line = formatRowsPerStoreCensus(counts);
    expect(line).toBe('Rows per store: Aldi 41, "Food, Lion" 57, Publix 55.');
    expect(rowsPerStoreInNote(`${line}`)).toEqual(counts);
    expect(coverageBaselineInNote(`All 3 chains have prices from the last day.\n${line}`)).toEqual(
      counts,
    );
  });

  it("keeps the highest rows per store from the last 7 mornings", () => {
    const history: Record<string, number>[] = [
      { Publix: 55, Aldi: 41 },
      { Publix: 55 },
      { Publix: 132, Aldi: 40 },
      { Publix: 24 },
      { Publix: 20 },
      { Publix: 18 },
      { Publix: 16 },
      { Publix: 200 },
    ];
    expect(coverageHighBaseline(history)).toEqual({ Publix: 132, Aldi: 41 });
    expect(coverageHighBaseline(history, 7)?.Publix).toBe(132);
    expect(coverageHighBaseline([{ Publix: 55 }])?.Publix).toBe(55);
  });

  it("names rows that start later and ranked chains with no store, without Needs you", () => {
    const note = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Lidl",
          freshFlyerCount: 50,
          rowsPerStore: 25,
          startingLaterPerStore: 5,
        }),
        priceChain({
          displayName: "Food Lion",
          freshFlyerCount: 44,
          rowsPerStore: 44,
        }),
        {
          displayName: "Target",
          admittedStore: false,
          saleSource: true,
          freshOfficialCount: 0,
          freshFlyerCount: 0,
          shopperRanked: true,
          catalogStoreCount: 0,
        },
        {
          displayName: "Dollar General",
          admittedStore: false,
          saleSource: true,
          freshOfficialCount: 0,
          freshFlyerCount: 0,
          shopperRanked: true,
          catalogStoreCount: 0,
        },
      ],
      priorChainPriceExceptions: [],
      previousRowsPerStore: null,
    });
    expect(note.body).toContain("All 2 chains have prices from the last day.");
    expect(note.body).toContain("Starting later this week: Lidl 5.");
    expect(note.body).toContain("Dollar General and Target have no store on file.");
    expect(note.body).toContain("Nothing needs you.");
    expect(note.needsAttention).toBe(false);
    expect(rowsPerStoreInNote(note.body)).toEqual({ "Food Lion": 44, Lidl: 25 });
  });

  it("does not compare the new shopper count with an older higher baseline", () => {
    const oldHigh = [{ Publix: 132 }];
    expect(shopperWindowBaselineHigh(oldHigh)).toBeNull();
    const marked: Record<string, number>[] = [
      { Publix: 73, [SHOPPER_WINDOW_BASELINE_KEY]: 1 },
      { Publix: 132 },
    ];
    expect(shopperWindowBaselineHigh(marked)).toEqual({ Publix: 73 });

    const first = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({ displayName: "Publix", freshFlyerCount: 440, rowsPerStore: 40 }),
      ],
      priorChainPriceExceptions: [],
      previousRowsPerStore: shopperWindowBaselineHigh(oldHigh),
      priorCoverageDropNames: [],
    });
    expect(first.body).not.toContain("down from");
    expect(first.needsAttention).toBe(false);
    expect(first.body).toContain("Nothing needs you.");
  });

  it("keeps a no-flyer chain quiet for two nights and says Needs you on the third", () => {
    const chains = [
      priceChain({
        displayName: "Food Lion",
        chainId: "food-lion",
        freshFlyerCount: 0,
        rowsPerStore: 0,
        shopperRanked: true,
      }),
      priceChain({ displayName: "Aldi", chainId: "aldi", freshFlyerCount: 40, rowsPerStore: 40 }),
    ];
    const first = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      noFlyerNights: { "food-lion": 1 },
      noFlyerGraceNights: 2,
      matchedToday: { "food-lion": 0, aldi: 20 },
      matchedPrevious: { "food-lion": 80, aldi: 20 },
      previousMorningRowsPerStore: { "Food Lion": 40, Aldi: 40, [SHOPPER_WINDOW_BASELINE_KEY]: 1 },
    });
    expect(first.body).toContain(
      "Food Lion: no flyer published last night (night 1 of 2, not counted as a failure).",
    );
    expect(first.body).not.toContain("Food Lion has no prices");
    expect(first.body).not.toContain("Food Lion fell from");
    expect(first.body).not.toContain("Food Lion matched ingredients fell");
    expect(first.needsAttention).toBe(false);
    expect(first.body).toContain("Nothing needs you.");

    const second = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      noFlyerNights: { "food-lion": 2 },
      noFlyerGraceNights: 2,
    });
    expect(second.body).toContain(
      "Food Lion: no flyer published last night (night 2 of 2, not counted as a failure).",
    );
    expect(second.needsAttention).toBe(false);
    expect(second.body).toContain("Nothing needs you.");

    const third = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: chains,
      priorChainPriceExceptions: [],
      noFlyerNights: { "food-lion": 3 },
      noFlyerGraceNights: 2,
    });
    expect(third.body).toContain("Food Lion has had no flyer for 3 nights.");
    expect(third.needsAttention).toBe(true);
    expect(third.body.endsWith("Needs you.")).toBe(true);
  });

  it("does not compare matched ingredients when tonight's ad has not started", () => {
    const early = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 220,
          rowsPerStore: 20,
          shopperRanked: true,
          earlyAd: true,
        }),
      ],
      priorChainPriceExceptions: [],
      matchedToday: { publix: 126 },
      matchedPrevious: { publix: 290 },
      previousMorningRowsPerStore: { Publix: 20, [SHOPPER_WINDOW_BASELINE_KEY]: 1 },
    });
    expect(early.body).toContain(
      "Publix posted next week's ad early; matched counts compared again once it starts.",
    );
    expect(early.body).not.toContain("matched ingredients fell");
    expect(early.needsAttention).toBe(false);
    expect(early.body).toContain("Nothing needs you.");

    const realDrop = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 220,
          rowsPerStore: 20,
          shopperRanked: true,
        }),
      ],
      priorChainPriceExceptions: [],
      matchedToday: { publix: 126 },
      matchedPrevious: { publix: 290 },
    });
    expect(realDrop.body).toContain("Publix matched ingredients fell from 290 to 126.");
    expect(realDrop.needsAttention).toBe(true);

    const mixed = composeMorningReport({
      ...quiet,
      addSkipped: "not-add-day",
      chainPrices: [
        priceChain({
          displayName: "Publix",
          chainId: "publix",
          freshFlyerCount: 220,
          rowsPerStore: 20,
          shopperRanked: true,
          earlyAd: true,
        }),
        priceChain({
          displayName: "Aldi",
          chainId: "aldi",
          freshFlyerCount: 40,
          rowsPerStore: 10,
          shopperRanked: true,
        }),
      ],
      priorChainPriceExceptions: [],
      matchedToday: { publix: 126, aldi: 8 },
      matchedPrevious: { publix: 290, aldi: 40 },
      previousMorningRowsPerStore: {
        Publix: 20,
        Aldi: 40,
        [SHOPPER_WINDOW_BASELINE_KEY]: 1,
      },
    });
    expect(mixed.body).toContain(
      "Publix posted next week's ad early; matched counts compared again once it starts.",
    );
    expect(mixed.body).not.toContain("Publix matched ingredients fell");
    expect(mixed.body).toContain("Aldi matched ingredients fell from 40 to 8.");
    expect(mixed.body).toContain("Aldi fell from 40 to 10 rows per store.");
    expect(mixed.needsAttention).toBe(true);
  });

  it("accepts only a Discord webhook URL", () => {
    expect(
      isDiscordWebhookUrl("https://discord.com/api/webhooks/1/token"),
    ).toBe(true);
    expect(isDiscordWebhookUrl("https://example.com/api/webhooks/1/token")).toBe(
      false,
    );
    expect(isDiscordWebhookUrl(undefined)).toBe(false);
  });
});
