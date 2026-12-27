import { describe, expect, it } from "vitest";
import {
  decideStoreActiveZipScope,
  storeIsInActiveZipScope,
  type ActiveZipScopeSnapshot,
} from "@/lib/active-zip-scope";

const active: ActiveZipScopeSnapshot = {
  ok: true,
  zipCodes: new Set(["23111", "23220"]),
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

  it("rejects a store whose postal code is not an active ZIP", () => {
    expect(
      storeIsInActiveZipScope({ ...store, postalCode: "23112" }, active),
    ).toBe(false);
  });

  it("treats a missing postal code as out of scope", () => {
    expect(
      decideStoreActiveZipScope({ ...store, postalCode: null }, active),
    ).toEqual({ inScope: false, reason: "missing postal code" });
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
});
