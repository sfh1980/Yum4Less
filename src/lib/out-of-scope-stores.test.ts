import { describe, expect, it } from "vitest";
import {
  decideOutOfScopeAction,
  formatOutOfScopeStoreLine,
  formatOutOfScopeSummary,
  storeHasUsableSourceId,
  type OutOfScopeStorePlan,
} from "@/lib/out-of-scope-stores";

function plan(overrides: Partial<OutOfScopeStorePlan>): OutOfScopeStorePlan {
  return {
    id: "osm-node-99",
    name: "Grocery pin",
    chain: "osm",
    postalCode: "23112",
    nearestActiveZip: "23111",
    decision: "DELETE",
    reason: "no usable chain store id; postal code is not an active ZIP",
    priceRows: 0,
    foreignKeyRefs:
      "price_observations=0; store_identities=1; store_identity_aliases=1",
    identityRowsToRemove: 1,
    aliasRowsToRemove: 1,
    keptIdentityNotes: [],
    blockedTable: null,
    ...overrides,
  };
}

describe("out-of-scope HIDE vs DELETE", () => {
  it("hides a Publix locator row that can be used later", () => {
    expect(
      decideOutOfScopeAction({
        id: "publix-1592",
        sourceStoreId: "1592",
        duplicateOf: null,
      }),
    ).toEqual({
      decision: "HIDE",
      reason: "usable chain store id; hide until the ZIP is active",
    });
  });

  it("hides a Kroger location id", () => {
    expect(
      storeHasUsableSourceId({
        id: "kroger-bellgrade",
        sourceStoreId: "02900512",
      }),
    ).toBe(true);
    expect(
      decideOutOfScopeAction({
        id: "kroger-09700123",
        sourceStoreId: "09700123",
        duplicateOf: null,
      }).decision,
    ).toBe("HIDE");
  });

  it("deletes a duplicate of another store row", () => {
    expect(
      decideOutOfScopeAction({
        id: "osm-node-1",
        sourceStoreId: "osm-node-1",
        duplicateOf: "publix-1592",
      }),
    ).toEqual({
      decision: "DELETE",
      reason: "duplicate of publix-1592",
    });
  });

  it("deletes a grocery-file pin with no usable source id", () => {
    expect(
      decideOutOfScopeAction({
        id: "osm-node-99",
        sourceStoreId: "osm-node-99",
        duplicateOf: null,
      }).decision,
    ).toBe("DELETE");
  });
});

describe("out-of-scope dry-run lines", () => {
  it("prints identity and alias cleanup for a DELETE store", () => {
    expect(formatOutOfScopeStoreLine(plan({}))).toContain(
      "will also remove 1 identity rows / 1 alias rows",
    );
  });

  it("prints a kept shared identity", () => {
    expect(
      formatOutOfScopeStoreLine(
        plan({
          identityRowsToRemove: 0,
          keptIdentityNotes: ["kept identity publix-keep; unlinked this store"],
        }),
      ),
    ).toContain("kept identity publix-keep; unlinked this store");
  });

  it("prints BLOCKED with the table name", () => {
    expect(
      formatOutOfScopeStoreLine(
        plan({
          decision: "BLOCKED",
          blockedTable: "price_observations",
          identityRowsToRemove: 0,
          aliasRowsToRemove: 0,
        }),
      ),
    ).toContain("BLOCKED: price_observations");
  });

  it("summarizes HIDE, DELETE, and BLOCKED", () => {
    expect(
      formatOutOfScopeSummary([
        plan({ id: "hide-1", decision: "HIDE" }),
        plan({ id: "delete-1", decision: "DELETE" }),
        plan({
          id: "blocked-1",
          decision: "BLOCKED",
          blockedTable: "oos_cleanup_fk_probe",
        }),
      ]),
    ).toBe("HIDE 1 / DELETE 1 / BLOCKED 1");
  });

  it("names stores the mass-drop guard kept", () => {
    expect(
      formatOutOfScopeSummary(
        [plan({ id: "delete-1", decision: "DELETE" })],
        2,
      ),
    ).toBe("HIDE 0 / DELETE 1 / BLOCKED 0; mass-drop guard kept 2 stores; not planned");
  });
});
