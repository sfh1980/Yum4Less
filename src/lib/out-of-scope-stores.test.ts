import { describe, expect, it } from "vitest";
import {
  decideOutOfScopeAction,
  storeHasUsableSourceId,
} from "@/lib/out-of-scope-stores";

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
