import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZipLookupResult } from "@/lib/geocoding";
import { OSM_OVERPASS_DISABLED_MESSAGE } from "@/lib/osm-food-retail-discovery";

const readIngestMarket = vi.fn();
const upsertActiveMarket = vi.fn();
const saveMarketDensity = vi.fn();
const resolveZipLocation = vi.fn();
const discoverMapContextStores = vi.fn();
const rememberIngestZipGeocode = vi.fn();
const listCatalogStoresNearLocation = vi.fn();
const resolveZctaGeometry = vi.fn();
const readOsmGroceryPlacesNear = vi.fn();

vi.mock("@/lib/active-markets", () => ({
  isMissingActiveMarketsSchema: (error: unknown) =>
    /active_markets/i.test(String(error instanceof Error ? error.message : error)),
  readIngestMarket: (...args: unknown[]) => readIngestMarket(...args),
  upsertActiveMarket: (...args: unknown[]) => upsertActiveMarket(...args),
  saveMarketDensity: (...args: unknown[]) => saveMarketDensity(...args),
}));

vi.mock("@/lib/geocoding", () => ({
  resolveZipLocation: (...args: unknown[]) => resolveZipLocation(...args),
}));

vi.mock("@/lib/map-context-discovery", () => ({
  discoverMapContextStores: (...args: unknown[]) => discoverMapContextStores(...args),
}));

vi.mock("@/lib/market-catalog-repository", () => ({
  listCatalogStoresNearLocation: (...args: unknown[]) =>
    listCatalogStoresNearLocation(...args),
}));

vi.mock("@/lib/geo/zcta-boundary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/geo/zcta-boundary")>();
  return {
    ...actual,
    resolveZctaGeometry: (...args: unknown[]) => resolveZctaGeometry(...args),
  };
});

vi.mock("@/lib/zip-geocode-cache", () => ({
  rememberIngestZipGeocode: (...args: unknown[]) => rememberIngestZipGeocode(...args),
}));

vi.mock("@/lib/osm-grocery-places", () => ({
  readOsmGroceryPlacesNear: (...args: unknown[]) => readOsmGroceryPlacesNear(...args),
}));

const {
  parseOwnerMarketZipInput,
  inspectOwnerIngestMarket,
  activateOwnerIngestMarket,
  NO_RANKED_V1_CHAIN_PREVIEW_NOTICE,
} = await import("@/lib/owner/ingest-markets");

function geocodeOk(zipCode = "23220"): ZipLookupResult {
  return {
    ok: true,
    providerConfigured: true,
    location: {
      zipCode,
      city: "Richmond",
      state: "VA",
      latitude: 37.5467,
      longitude: -77.4366,
      source: "geocodio",
    },
  };
}

describe("owner ingest markets", () => {
  const originalOverpass = process.env.YUM4LESS_OSM_OVERPASS_DISABLED;

  beforeEach(() => {
    delete process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
    readOsmGroceryPlacesNear.mockResolvedValue({ places: [], hiddenIds: [] });
  });

  afterEach(() => {
    readIngestMarket.mockReset();
    upsertActiveMarket.mockReset();
    resolveZipLocation.mockReset();
    discoverMapContextStores.mockReset();
    rememberIngestZipGeocode.mockReset();
    saveMarketDensity.mockReset();
    listCatalogStoresNearLocation.mockReset();
    resolveZctaGeometry.mockReset();
    readOsmGroceryPlacesNear.mockReset();
    if (originalOverpass === undefined) {
      delete process.env.YUM4LESS_OSM_OVERPASS_DISABLED;
    } else {
      process.env.YUM4LESS_OSM_OVERPASS_DISABLED = originalOverpass;
    }
  });

  beforeEach(() => {
    listCatalogStoresNearLocation.mockResolvedValue([]);
    resolveZctaGeometry.mockResolvedValue({
      ok: true,
      source: "cache",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-77.55, 37.45],
            [-77.35, 37.45],
            [-77.35, 37.65],
            [-77.55, 37.65],
            [-77.55, 37.45],
          ],
        ],
      },
    });
  });

  it("rejects a body without a 5-digit ZIP", () => {
    expect(parseOwnerMarketZipInput({ zipCode: "2311" })).toEqual({
      ok: false,
      error: "Enter a 5-digit ZIP code.",
    });
  });

  it("accepts ZIP 23111 when the owner types it", () => {
    expect(parseOwnerMarketZipInput({ zipCode: "23111" })).toEqual({
      ok: true,
      zipCode: "23111",
    });
  });

  it("fails closed when geocode fails", async () => {
    resolveZipLocation.mockResolvedValue({
      ok: false,
      error: "GEOCODIO_API_KEY is required in production. Seed ZIP coordinates are disabled.",
      providerConfigured: false,
    });

    await expect(inspectOwnerIngestMarket("99999")).resolves.toEqual({
      ok: false,
      error: "GEOCODIO_API_KEY is required in production. Seed ZIP coordinates are disabled.",
    });
    expect(upsertActiveMarket).not.toHaveBeenCalled();
  });

  it("fails closed outside the continental US", async () => {
    resolveZipLocation.mockResolvedValue({
      ok: true,
      providerConfigured: true,
      location: {
        zipCode: "96813",
        city: "Honolulu",
        state: "HI",
        latitude: 21.3,
        longitude: -157.85,
        source: "geocodio",
      },
    });

    await expect(inspectOwnerIngestMarket("96813")).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/continental US/i),
    });
    expect(upsertActiveMarket).not.toHaveBeenCalled();
  });

  it("returns a short store list without inserting", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue(null);
    discoverMapContextStores.mockResolvedValue({
      stores: [
        {
          id: "osm-kroger-1",
          name: "Kroger",
          city: "Richmond",
          state: "VA",
          kind: "grocery",
          latitude: 37.5467,
          longitude: -77.4366,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-kroger-1",
        },
      ],
      sources: [],
    });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected).toMatchObject({
      ok: true,
      result: {
        zipCode: "23220",
        alreadyActive: false,
        stores: [{ name: "Kroger", city: "Richmond", state: "VA", kind: "grocery" }],
      },
    });
    if (inspected.ok) {
      expect(inspected.result.admission.densityClass).toBe("rural");
      expect(inspected.result.admission.groceryCountIn8Mi).toBe(1);
      expect(inspected.result.admission.ingestMiles).toBe(26);
      expect(inspected.result.admission.headline).toMatch(
        /ingest ZIP outline \(cap 26 mi\)/,
      );
    }
    expect(upsertActiveMarket).not.toHaveBeenCalled();
    if (inspected.ok) {
      expect(inspected.result.admission.chainTools.some((row) => row.chainId === "kroger")).toBe(
        true,
      );
      expect(inspected.result.warnings).not.toContain(NO_RANKED_V1_CHAIN_PREVIEW_NOTICE);
    }
  });

  it("lists 8-mile grocery pins outside the ZIP shape as other-ZIP neighbors", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue(null);
    resolveZctaGeometry.mockResolvedValue({
      ok: true,
      source: "cache",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-77.45, 37.53],
            [-77.42, 37.53],
            [-77.42, 37.56],
            [-77.45, 37.56],
            [-77.45, 37.53],
          ],
        ],
      },
    });
    discoverMapContextStores.mockResolvedValue({
      stores: [
        {
          id: "osm-kroger-lombardy",
          name: "Kroger",
          city: "Richmond",
          state: "VA",
          kind: "grocery",
          latitude: 37.5467,
          longitude: -77.4366,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-kroger-lombardy",
        },
        {
          id: "osm-publix-carytown",
          name: "Publix",
          city: "Richmond",
          state: "VA",
          kind: "grocery",
          latitude: 37.57,
          longitude: -77.48,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-publix-carytown",
        },
      ],
      sources: [],
    });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    const kroger = inspected.result.stores.find((store) => store.name === "Kroger");
    const publix = inspected.result.stores.find((store) => store.name === "Publix");
    expect(kroger?.inIngestFence).toBe(true);
    expect(publix?.inIngestFence).toBe(false);
    expect(inspected.result.zctaGeometry).toEqual({
      type: "Polygon",
      coordinates: [
        [
          [-77.45, 37.53],
          [-77.42, 37.53],
          [-77.42, 37.56],
          [-77.45, 37.56],
          [-77.45, 37.53],
        ],
      ],
    });
    expect(inspected.result.warnings.join(" ")).toMatch(/outside this ZIP shape/i);
  });

  it("overlays catalog pins and lists OSM pins without address tags near the ZIP city", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue(null);
    listCatalogStoresNearLocation.mockResolvedValue([
      {
        id: "kroger-02900529",
        name: "Kroger",
        kind: "grocery",
        city: "Richmond",
        state: "VA",
        latitude: 37.5467,
        longitude: -77.4366,
        sourceName: "kroger-official-api",
      },
    ]);
    discoverMapContextStores.mockResolvedValue({
      stores: [
        {
          id: "osm-7-11",
          name: "7-Eleven",
          city: "Unknown",
          state: "Unknown",
          kind: "specialty",
          latitude: 37.55,
          longitude: -77.44,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-7-11",
        },
        {
          id: "osm-capt-gregs",
          name: "Capt Gregs Seafood",
          city: "Mechanicsville",
          state: "VA",
          kind: "grocery",
          latitude: 37.55,
          longitude: -77.43,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-capt-gregs",
        },
        {
          id: "osm-joes",
          name: "Joe's",
          city: "Unknown",
          state: "Unknown",
          kind: "grocery",
          latitude: 37.54,
          longitude: -77.43,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-joes",
        },
      ],
      sources: [],
    });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(inspected.result.stores.map((store) => store.name)).toEqual([
      "Joe's",
      "Kroger",
    ]);
    expect(inspected.result.stores.find((store) => store.name === "Kroger")).toMatchObject({
      city: "Richmond",
      state: "VA",
      localityIsApproximate: false,
    });
    expect(inspected.result.warnings.join(" ")).toMatch(
      /Omitted 2 convenience, bakery, or specialty/i,
    );
  });

  it("warns when the first look has no shopper-ranked v1 chain", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue(null);
    discoverMapContextStores.mockResolvedValue({
      stores: [
        {
          id: "osm-bjs-1",
          name: "BJ's Wholesale Club",
          city: "Richmond",
          state: "VA",
          kind: "big-box",
          latitude: 37.5467,
          longitude: -77.4366,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-bjs-1",
        },
      ],
      sources: [],
    });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(inspected.result.warnings).toContain(NO_RANKED_V1_CHAIN_PREVIEW_NOTICE);
    expect(upsertActiveMarket).not.toHaveBeenCalled();
  });

  it("does not fail when the first store look is empty", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue(null);
    discoverMapContextStores.mockResolvedValue({ stores: [], sources: [] });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(inspected.result.stores).toEqual([]);
    expect(inspected.result.warnings.join(" ")).toMatch(/No grocery pins/i);
    expect(inspected.result.warnings).toContain(NO_RANKED_V1_CHAIN_PREVIEW_NOTICE);
  });

  it("skips insert when the ZIP is already active", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue({
      zipCode: "23220",
      status: "active",
      priority: 100,
      source: "ops",
      latitude: 37.5467,
      longitude: -77.4366,
      notes: null,
      densityClass: null,
      ingestMiles: null,
      updatedAt: "2026-08-27T12:00:00.000Z",
    });
    discoverMapContextStores.mockResolvedValue({ stores: [], sources: [] });

    const activated = await activateOwnerIngestMarket("23220");
    expect(activated).toMatchObject({
      ok: true,
      result: { alreadyActive: true, activatedNow: false },
    });
    expect(upsertActiveMarket).not.toHaveBeenCalled();
  });

  it("activates a new ZIP after a successful inspect", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        zipCode: "23220",
        status: "active",
        priority: 100,
        source: "ops",
        latitude: 37.5467,
        longitude: -77.4366,
        notes: "Activated by /owner Markets",
        densityClass: "rural",
        ingestMiles: 26,
        updatedAt: "2026-08-27T12:00:00.000Z",
      });
    discoverMapContextStores.mockResolvedValue({
      stores: [
        {
          id: "osm-kroger-1",
          name: "Kroger",
          city: "Richmond",
          state: "VA",
          kind: "grocery",
          latitude: 37.5467,
          longitude: -77.4366,
          sourceName: "openstreetmap-overpass",
          sourceStoreId: "osm-kroger-1",
        },
      ],
      sources: [],
    });
    upsertActiveMarket.mockResolvedValue(undefined);
    rememberIngestZipGeocode.mockResolvedValue(undefined);

    const activated = await activateOwnerIngestMarket("23220");
    expect(activated).toMatchObject({
      ok: true,
      result: { alreadyActive: true, activatedNow: true, zipCode: "23220" },
    });
    expect(upsertActiveMarket).toHaveBeenCalledWith({
      zipCode: "23220",
      source: "ops",
      latitude: 37.5467,
      longitude: -77.4366,
      densityClass: "rural",
      ingestMiles: 26,
      notes: "Activated by /owner Markets",
    });
    expect(rememberIngestZipGeocode).toHaveBeenCalled();
  });

  it("says the lookup was turned off and does not save a density", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValue({
      zipCode: "23220",
      status: "active",
      priority: 100,
      source: "ops",
      latitude: 37.5467,
      longitude: -77.4366,
      notes: null,
      densityClass: "urban",
      ingestMiles: 9,
      updatedAt: "2026-08-27T12:00:00.000Z",
    });
    discoverMapContextStores.mockResolvedValue({
      stores: [],
      sources: [
        {
          source: "openstreetmap-overpass",
          stores: [],
          message: OSM_OVERPASS_DISABLED_MESSAGE,
        },
      ],
    });

    const inspected = await inspectOwnerIngestMarket("23220");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(inspected.result.lookupTurnedOff).toBe(true);
    expect(inspected.result.admission.densityClass).toBeNull();
    expect(inspected.result.admission.headline).toBe(
      `23220 · Richmond, VA · ${OSM_OVERPASS_DISABLED_MESSAGE} · already active`,
    );
    expect(inspected.result.warnings).toContain(OSM_OVERPASS_DISABLED_MESSAGE);
    expect(inspected.result.warnings.join(" ")).not.toMatch(/failed|timed out/i);
    expect(saveMarketDensity).not.toHaveBeenCalled();
  });

  it("activates a new ZIP without writing a density when lookup is turned off", async () => {
    resolveZipLocation.mockResolvedValue(geocodeOk());
    readIngestMarket.mockResolvedValueOnce(null).mockResolvedValueOnce({
      zipCode: "23220",
      status: "active",
      priority: 100,
      source: "ops",
      latitude: 37.5467,
      longitude: -77.4366,
      notes: "Activated by /owner Markets",
      densityClass: null,
      ingestMiles: null,
      updatedAt: "2026-08-27T12:00:00.000Z",
    });
    discoverMapContextStores.mockResolvedValue({
      stores: [],
      sources: [
        {
          source: "openstreetmap-overpass",
          stores: [],
          message: OSM_OVERPASS_DISABLED_MESSAGE,
        },
      ],
    });
    upsertActiveMarket.mockResolvedValue(undefined);
    rememberIngestZipGeocode.mockResolvedValue(undefined);

    const activated = await activateOwnerIngestMarket("23220", {
      notes: "Activated by the morning job",
    });
    expect(activated.ok).toBe(true);
    expect(upsertActiveMarket).toHaveBeenCalledWith(
      expect.objectContaining({
        zipCode: "23220",
        densityClass: null,
        ingestMiles: null,
        notes: "Activated by the morning job",
      }),
    );
    expect(saveMarketDensity).not.toHaveBeenCalled();
  });

  it("previews grocery-file pins inside the fence and does not save density", async () => {
    process.env.YUM4LESS_OSM_OVERPASS_DISABLED = "1";
    resolveZipLocation.mockResolvedValue(geocodeOk("28269"));
    readIngestMarket.mockResolvedValue({
      zipCode: "28269",
      status: "active",
      priority: 100,
      source: "ops",
      latitude: 35.33,
      longitude: -80.79,
      notes: null,
      densityClass: "rural",
      ingestMiles: 26,
      updatedAt: "2026-10-21T12:00:00.000Z",
    });
    readOsmGroceryPlacesNear.mockResolvedValue({
      places: [
        {
          id: "osm-node-1",
          name: "Food Lion",
          kind: "grocery",
          city: "Charlotte",
          state: "NC",
          latitude: 37.5467,
          longitude: -77.4366,
          sourceName: "osm-extract",
          sourceStoreId: "osm-node-1",
        },
        {
          id: "osm-node-2",
          name: "Kroger",
          kind: "grocery",
          city: "Charlotte",
          state: "NC",
          latitude: 37.55,
          longitude: -77.44,
          sourceName: "osm-extract",
          sourceStoreId: "osm-node-2",
        },
      ],
      hiddenIds: [],
    });

    const inspected = await inspectOwnerIngestMarket("28269");
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) {
      return;
    }
    expect(discoverMapContextStores).not.toHaveBeenCalled();
    expect(inspected.result.lookupTurnedOff).toBe(true);
    expect(inspected.result.admission.headline).toContain("rural");
    expect(inspected.result.admission.headline).toContain("26 mi");
    expect(inspected.result.admission.headline).toContain("2 grocery-file pins");
    expect(inspected.result.admission.headline).toContain("Stores come from the grocery file.");
    expect(inspected.result.warnings).toContain("Stores come from the grocery file.");
    expect(inspected.result.warnings).not.toContain(
      "Store lookup was turned off on purpose.",
    );
    expect(inspected.result.stores.map((store) => store.name).sort()).toEqual([
      "Food Lion",
      "Kroger",
    ]);
    expect(saveMarketDensity).not.toHaveBeenCalled();
  });
});
