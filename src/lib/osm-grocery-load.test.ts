import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildStoreMapLocationNote } from "@/lib/store-map-location-copy";
import { buildStoreMapPricingLabel } from "@/lib/store-pricing-status-copy";
import { readPricedAreaCoverageSentence } from "@/lib/priced-area-coverage";
import { getProviderRolloutForCatalogStore } from "@/lib/provider-rollout";
import {
  explainOsmGrocerySkip,
  formatOsmGroceryLoadSummary,
  loadOsmGroceryFile,
  parseOsmXml,
} from "@/lib/osm-grocery-load";
import { mergeOsmGroceryPlaces } from "@/lib/osm-grocery-places";
import { OSM_EXTRACT_SOURCE } from "@/lib/osm-grocery-file";

const FIXTURE = `<?xml version="1.0"?>
<osm>
  <node id="880101" lat="35.3200" lon="-80.8400" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="supermarket"/>
    <tag k="name" v="Fixture Grocery"/>
  </node>
  <node id="880102" lat="35.3201" lon="-80.8401" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="convenience"/>
    <tag k="name" v="Fixture Convenience"/>
  </node>
  <node id="880103" lat="35.3202" lon="-80.8402" timestamp="2026-11-01T00:00:00Z">
    <tag k="amenity" v="fuel"/>
    <tag k="name" v="Fixture Fuel"/>
  </node>
  <node id="880104" lat="35.3210" lon="-80.8410" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="department_store"/>
    <tag k="name" v="Marshalls"/>
  </node>
  <node id="880105" lat="35.3211" lon="-80.8411" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="department_store"/>
    <tag k="name" v="Target"/>
  </node>
  <node id="880112" lat="35.3212" lon="-80.8412" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="grocery"/>
    <tag k="name" v="Fixture Small Grocer"/>
  </node>
  <node id="880113" lat="35.3213" lon="-80.8413" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="greengrocer"/>
    <tag k="name" v="Fixture Greens"/>
  </node>
  <node id="880114" lat="35.3214" lon="-80.8414" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="wholesale"/>
    <tag k="name" v="Fixture Wholesale"/>
  </node>
  <node id="880115" lat="35.3215" lon="-80.8415" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="variety_store"/>
    <tag k="name" v="Dollar General"/>
  </node>
  <node id="880116" lat="35.3216" lon="-80.8416" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="variety_store"/>
    <tag k="name" v="Five Below"/>
  </node>
  <node id="880110" lat="35.3200" lon="-80.8400" timestamp="2026-11-01T00:00:00Z"/>
  <node id="880111" lat="35.3204" lon="-80.8404" timestamp="2026-11-01T00:00:00Z"/>
  <way id="880201" timestamp="2026-11-01T00:00:00Z">
    <nd ref="880110"/>
    <nd ref="880111"/>
    <tag k="shop" v="bakery"/>
    <tag k="name" v="Fixture Bakery"/>
  </way>
  <node id="880117" lat="35.3217" lon="-80.8417" timestamp="2026-11-01T00:00:00Z">
    <tag k="shop" v="supermarket"/>
    <tag k="name" v="Food Lion"/>
  </node>
  <node id="880118" lat="35.3218" lon="-80.8418" timestamp="2026-11-01T00:00:00Z">
    <tag k="amenity" v="pharmacy"/>
    <tag k="name" v="Target"/>
  </node>
  <way id="880202" timestamp="2026-11-01T00:00:00Z">
    <nd ref="880110"/>
    <nd ref="880111"/>
    <tag k="building" v="retail"/>
    <tag k="name" v="Food Lion"/>
  </way>
</osm>
`;

describe("osm grocery file filter", () => {
  it("keeps grocery shops and weekly-ad chains, and drops single-category shops", () => {
    const extract = parseOsmXml(FIXTURE, new Date("2026-11-01T00:00:00Z"));
    expect(extract.places.map((place) => place.name).sort()).toEqual([
      "Dollar General",
      "Fixture Greens",
      "Fixture Grocery",
      "Fixture Small Grocer",
      "Fixture Wholesale",
      "Food Lion",
      "Target",
    ]);
    expect(extract.places.find((place) => place.name === "Food Lion")?.shopTag).toBe(
      "supermarket",
    );
    expect(extract.places.find((place) => place.name === "Dollar General")?.shopTag).toBe(
      "variety_store",
    );
    expect(extract.places.map((place) => place.osmId)).not.toContain(880202);
    expect(extract.places.map((place) => place.osmId)).not.toContain(880118);
    expect(extract.counts.skippedConvenience).toBe(1);
    expect(extract.counts.skippedFuel).toBe(1);
    expect(extract.counts.skippedSingleCategory).toBe(1);
    expect(extract.counts.skippedOther).toBe(4);
    expect(extract.counts.kept).toBe(7);
    expect(extract.fileTimestamp.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(explainOsmGrocerySkip({
      tags: { shop: "convenience" },
      name: "Shop",
      hasPoint: true,
    })).toBe("convenience");
    expect(explainOsmGrocerySkip({
      tags: { name: "Food Lion", building: "retail" },
      name: "Food Lion",
      hasPoint: true,
    })).toBe("other");
    expect(explainOsmGrocerySkip({
      tags: { shop: "supermarket", name: "Food Lion" },
      name: "Food Lion",
      hasPoint: true,
    })).toBe("keep");
    expect(explainOsmGrocerySkip({
      tags: { shop: "variety_store", name: "Dollar General" },
      name: "Dollar General",
      hasPoint: true,
    })).toBe("keep");
    expect(explainOsmGrocerySkip({
      tags: { amenity: "pharmacy", name: "Target" },
      name: "Target",
      hasPoint: true,
    })).toBe("other");
  });

  it("dry-run summary counts a chain-named way that has no shop tag", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yum4less-osm-shopless-"));
    const filePath = join(dir, "shopless.osm");
    writeFileSync(
      filePath,
      `<?xml version="1.0"?>
<osm>
  <node id="880110" lat="35.3200" lon="-80.8400" timestamp="2026-11-01T00:00:00Z"/>
  <node id="880111" lat="35.3204" lon="-80.8404" timestamp="2026-11-01T00:00:00Z"/>
  <way id="880202" timestamp="2026-11-01T00:00:00Z">
    <nd ref="880110"/>
    <nd ref="880111"/>
    <tag k="building" v="retail"/>
    <tag k="name" v="Food Lion"/>
  </way>
</osm>
`,
      "utf8",
    );
    const summary = await loadOsmGroceryFile({ filePath, dryRun: true });
    const text = formatOsmGroceryLoadSummary(summary);
    expect(summary.dryRun).toBe(true);
    expect(summary.wrote).toBe(false);
    expect(summary.kept).toBe(0);
    expect(summary.skippedOther).toBe(1);
    expect(summary.wouldInsert).toBe(0);
    expect(text).toContain("Skipped other: 1");
    expect(text).toContain("Kept: 0");
    expect(text).toContain("Dry run: no rows written.");
  });

  it("uses the existing no-price wording and does not duplicate a saved pin", () => {
    const place = {
      id: "osm-node-880101",
      name: "Fixture Grocery",
      kind: "grocery" as const,
      city: "",
      state: "",
      latitude: 35.32,
      longitude: -80.84,
      sourceName: OSM_EXTRACT_SOURCE,
    };
    const rollout = getProviderRolloutForCatalogStore(place);
    expect(rollout.recommendationEnabled).toBe(false);
    expect(
      buildStoreMapPricingLabel({
        recommendationEnabled: rollout.recommendationEnabled,
        rolloutStatus: rollout.status,
        chain: rollout.chain,
      }),
    ).toBe("Available in a future release");
    expect(buildStoreMapLocationNote({ storeId: place.id, sourceName: place.sourceName })).toContain(
      "OpenStreetMap",
    );
    expect(readPricedAreaCoverageSentence({ NODE_ENV: "test" })).toContain(
      "Dinner price estimates are available today",
    );
    const merged = mergeOsmGroceryPlaces(
      [{ ...place, name: "Publix Locator", sourceName: "publix-store-locator" }],
      [place],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.name).toBe("Publix Locator");
    expect(merged[0]?.sourceName).toBe("publix-store-locator");
  });
});
