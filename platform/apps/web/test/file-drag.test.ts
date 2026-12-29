import { describe, expect, it } from "vitest";
import { dropEffect, movable } from "../src/pages/files/file-drag";
import type { DriveItem } from "../src/client/types";

const from = { id: "one", app: "drive", space: "private", folder: "parent" } as DriveItem;
const to = { space: "private", folder: "other", name: "Other" } as const;
const source = { items: [from], allowCopy: true };
describe("moving in Files", () => {
  it("keeps originals in their space and respects disabled copying", () => {
    expect(dropEffect(source, to, false)).toBe("move");
    expect(dropEffect(source, to, true)).toBe("copy");
    expect(dropEffect(source, { ...to, space: "workspace" }, false)).toBe("copy");
    expect(dropEffect({ ...source, allowCopy: false }, { ...to, space: "workspace" }, false)).toBe("none");
    expect(dropEffect(source, { ...to, limited: true }, false)).toBe("copy");
  });
  it("rejects self, known descendants, same-folder moves and mixed permissions", () => {
    expect(dropEffect(source, { ...to, folder: "one" }, false)).toBe("none");
    expect(dropEffect(source, { ...to, parents: ["home", "one"] }, true)).toBe("none");
    expect(dropEffect(source, { ...to, folder: "parent" }, false)).toBe("none");
    expect(dropEffect({ ...source, items: [from, { ...from, id: "two", readOnly: true }] }, to, false)).toBe("none");
    expect(movable({ ...from, app: "external" })).toBe(false);
    expect(movable({ ...from, sharedSpace: true })).toBe(false);
    expect(movable({ ...from, libraryRole: "contributor" })).toBe(false);
    expect(movable({ ...from, trashedAt: "2026-12-25" })).toBe(false);
  });
});
