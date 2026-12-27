import { describe, expect, it } from "vitest";
import { checkedRegistrations, productSlots, type ProductSlot } from "../src/mcp-product-slots.js";

const org = "org_test0001";
const allocated = (name: string): ProductSlot => ({
  requestedApp: name, installedApp: name, installedOrg: org,
  installedScopes: '["context:read"]', installedReview: "review", installedTools: "[]",
  productClient: "cl-client", productName: "Product", productScopes: "[]", productMetadata: "{}",
});
const absent: ProductSlot = {
  requestedApp: "notes", installedApp: null, installedOrg: null, installedScopes: null, installedReview: null,
  installedTools: null, productClient: null, productName: null, productScopes: null, productMetadata: null,
};
const drive = allocated("drive");

describe("product slots at the authorization snapshot", () => {
  it("accepts one to six distinct named products and represents absence explicitly", () => {
    for (let count = 1; count <= 6; count++) {
      const apps = Array.from({ length: count }, (_, i) => "test-" + i);
      expect(productSlots(org, apps)).toBeDefined();
      const rows = apps.map(allocated);
      for (let mask = 0; mask < 2 ** count; mask++) {
        const mixed = rows.map((row, i) => mask & (1 << i) ? row : { ...absent, requestedApp: row.requestedApp });
        const expected = apps.filter((_, i) => mask & (1 << i));
        expect(checkedRegistrations(org, apps, mixed.reverse()).map(r => r.appId).sort()).toEqual(expected);
      }
    }
    for (const ids of [[], ["notes", "notes"], ["not a slug"], ["a1","a2","a3","a4","a5","a6","a7"]]) {
      expect(() => productSlots(org, ids)).toThrow();
    }
  });

  it("refuses a missing, duplicate, misrouted or incomplete row before any policy decision", () => {
    for (const slots of [
      undefined, [], [drive], [drive, drive], [drive, absent, absent], [drive, { ...absent, requestedApp: null }],
      ...[
        { installedApp: "notes" }, { installedApp: null }, { installedOrg: "other" },
        { requestedApp: "extra" }, { installedOrg: null }, { installedReview: null }, { installedScopes: null },
      ].map(change => [absent, { ...drive, ...change }]),
    ]) expect(() => checkedRegistrations(org, ["notes", "drive"], slots)).toThrow(/snapshot/);
  });
});
