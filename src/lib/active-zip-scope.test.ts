import { describe, expect, it } from "vitest";
import {
  classifyStoreActiveZipDrop,
  decideStoreActiveZipScope,
  normalizeStorePostalCode,
  storeBelongsToActiveZip,
  storeIsInActiveZipScope,
  summarizeOutOfScopeReasons,
  type ActiveZipScopeSnapshot,
} from "@/lib/active-zip-scope";
import { buildActiveZipScopeImpactReport } from "@/lib/active-zip-scope-impact";
import type { GeoJsonGeometry } from "@/lib/geo/point-in-polygon";

const outline23111: GeoJsonGeometry = {
  type: "Polygon",
  coordinates: [
    [
      [-77.48, 37.54],
      [-77.31, 37.54],
      [-77.31, 37.69],
      [-77.48, 37.69],
      [-77.48, 37.54],
    ],
  ],
};

const active: ActiveZipScopeSnapshot = {
  ok: true,
  zipCodes: new Set(["23111", "23220"]),
  outlines: new Map([
    ["23111", outline23111],
    ["23220", null],
  ]),
  missingOutlineZipCodes: [],
  guardKeepStoreIds: new Set(),
};

const store = {
  id: "publix-1626",
  postalCode: "23111",
  latitude: 37.61,
  longitude: -77.33,
};

describe("active ZIP store scope", () => {
  it("keeps a store whose postal code is an active ZIP", () => {
    expect(storeIsInActiveZipScope(store, active)).toBe(true);
  });

  it("keeps a ZIP+4 postal code whose first 5 digits are an active ZIP", () => {
    expect(
      storeIsInActiveZipScope({ ...store, postalCode: "23111-2421" }, active),
    ).toBe(true);
    expect(normalizeStorePostalCode("23231-2421")).toBe("23231");
    expect(
      storeBelongsToActiveZip({ ...store, postalCode: "23111-2421" }, "23111", active),
    ).toBe(true);
  });

  it("rejects a ZIP+4 postal code whose first 5 digits are not an active ZIP", () => {
    expect(
      storeIsInActiveZipScope({ ...store, postalCode: "23112-2000" }, active),
    ).toBe(false);
  });

  it("rejects a store whose postal code is not an active ZIP", () => {
    expect(
      storeIsInActiveZipScope({ ...store, postalCode: "23112" }, active),
    ).toBe(false);
  });

  it("treats 2323 or abcde as out of scope", () => {
    expect(
      decideStoreActiveZipScope({ ...store, postalCode: "2323" }, active).inScope,
    ).toBe(false);
    expect(
      decideStoreActiveZipScope({ ...store, postalCode: "abcde" }, active).inScope,
    ).toBe(false);
  });

  it("treats a missing postal code as out of scope when every outline is saved and the pin is outside", () => {
    expect(
      decideStoreActiveZipScope(
        { ...store, postalCode: null, latitude: 37.4, longitude: -77.7 },
        {
          ...active,
          outlines: new Map([
            ["23111", outline23111],
            ["23220", outline23111],
          ]),
        },
      ),
    ).toEqual({ inScope: false, reason: "missing postal code" });
  });

  it("keeps a blank postal code when the pin sits inside an active ZIP outline", () => {
    expect(
      storeIsInActiveZipScope({ ...store, postalCode: null }, active),
    ).toBe(true);
  });

  it("does not drop a blank postal code when an active ZIP has no saved outline", () => {
    expect(
      decideStoreActiveZipScope(
        { ...store, postalCode: null, latitude: 37.4, longitude: -77.7 },
        active,
      ).inScope,
    ).toBe(true);
  });

  it("treats missing coordinates as out of scope", () => {
    expect(
      decideStoreActiveZipScope({ ...store, latitude: null }, active).inScope,
    ).toBe(false);
  });

  it("treats an active ZIP lookup failure as out of scope", () => {
    expect(
      decideStoreActiveZipScope(store, {
        ok: false,
        reason: "active_markets missing",
      }).inScope,
    ).toBe(false);
  });

  it("brings a previously hidden store back when its ZIP is active", () => {
    const hidden = { ...store, postalCode: "23112" };
    expect(storeIsInActiveZipScope(hidden, active)).toBe(false);
    const afterActivate: ActiveZipScopeSnapshot = {
      ok: true,
      zipCodes: new Set(["23111", "23220", "23112"]),
    };
    expect(storeIsInActiveZipScope(hidden, afterActivate)).toBe(true);
  });

  it("classifies impact drop reasons", () => {
    expect(
      classifyStoreActiveZipDrop({ ...store, postalCode: "23112-2000" }, active),
    ).toBe("zip_plus4");
    expect(
      classifyStoreActiveZipDrop(
        { ...store, postalCode: null, latitude: 37.4, longitude: -77.7 },
        {
          ...active,
          outlines: new Map([
            ["23111", outline23111],
            ["23220", outline23111],
          ]),
        },
      ),
    ).toBe("no postal");
  });
});

describe("active ZIP scope impact report", () => {
  it("counts Publix ZIP+4 as kept and Kroger other-ZIP as dropped", () => {
    const report = buildActiveZipScopeImpactReport({
      snapshot: {
        ok: true,
        zipCodes: new Set(["23111", "23220"]),
        outlines: new Map([
          ["23111", outline23111],
          ["23220", outline23111],
        ]),
        missingOutlineZipCodes: [],
      },
      stores: [
        {
          id: "publix-1596",
          sourceName: "publix-store-locator",
          postalCode: "23111-2421",
          latitude: 37.61,
          longitude: -77.33,
        },
        {
          id: "kroger-out",
          sourceName: "kroger-official-api",
          postalCode: "23112",
          latitude: 37.5,
          longitude: -77.65,
        },
        {
          id: "osm-aldi",
          sourceName: "osm-extract",
          postalCode: null,
          latitude: 37.61,
          longitude: -77.33,
        },
      ],
    });
    const publix = report.chains.find((row) => row.chain === "publix-store-locator");
    const kroger = report.chains.find((row) => row.chain === "kroger-official-api");
    expect(publix).toMatchObject({ priced: 1, kept: 1, dropped: 0 });
    expect(kroger).toMatchObject({ priced: 1, kept: 0, dropped: 1 });
    expect(kroger?.dropsByReason["other ZIP"]).toBe(1);
    expect(report.groceryFileKept).toBe(1);
  });
});

describe("out of scope summary", () => {
  it("counts missing postal codes and other ZIPs", () => {
    expect(
      summarizeOutOfScopeReasons([
        { inScope: false, reason: "missing postal code" },
        { inScope: false, reason: "postal code 23112 is not an active ZIP" },
        { inScope: false, reason: "postal code 23231 is not an active ZIP" },
        { inScope: true, reason: "in scope" },
      ]),
    ).toEqual({ total: 3, missingPostal: 1, otherZip: 2 });
  });
});
