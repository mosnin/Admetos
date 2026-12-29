import { describe, it, expect } from "vitest";
import { hits } from "../src/pages/files/box-selection";

const items = [
  { id: "one", left: 5, right: 30, top: 0, bottom: 30 },
  { id: "two", left: 31, right: 64, top: 0, bottom: 30 },
  { id: "three", left: 5, right: 30, top: 30, bottom: 60 },
];
const initial = new Set(["other-page", "two"]);
const strip = { left: 22, right: 32, top: 20, bottom: 30 };

describe("selection rectangle", () => {
  it("selects partially intersecting entries without including an adjacent row", () => {
    const { first, last, result } = hits(items, strip, initial, "replace");
    expect([...result]).toEqual(["one", "two"]);
    expect([first, last]).toEqual(["one", "two"]);
    expect([...initial]).toEqual(["other-page", "two"]);
  });

  it("preserves earlier picks, even outside the loaded page, when extending or toggling", () => {
    const plus = hits(items, strip, initial, "add");
    expect([...plus.result]).toEqual(["other-page", "two", "one"]);
    const flip = hits(items, strip, initial, "toggle");
    expect([...flip.result]).toEqual(["other-page", "one"]);
    expect([flip.first, flip.last]).toEqual(["one", "one"]);
  });

  it("a gap alone cannot select a neighbor", () => {
    const r = hits(items, { ...strip, left: 30, right: 31 }, initial, "replace");
    expect(r.result.size).toBe(0);
    expect(r.first).toBeUndefined();
    expect(r.last).toBeUndefined();
  });
});
