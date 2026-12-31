import { describe, expect, it } from "vitest";
import { editorRoute, filesCommandPath } from "../src/lib/files-http";

describe("Files editor transport", () => {
  it.each([
    ["saveDraft", "drafts", 16 * 1024 * 1024],
    ["coSync", "coedit", 13 * 1024 * 1024],
    ["liveSync", "live", 1024 * 1024],
    ["updateTrack", "captions", 320 * 1024],
  ] as const)("sends %s to its own bounded operation", (op, segment, max) => {
    expect(filesCommandPath(op)).toBe("/api/drive/" + segment);
    expect(editorRoute(segment)).toEqual({ op, max });
  });

  it("does not apply an editor budget to ordinary commands or object properties", () => {
    expect(filesCommandPath("inbox")).toBe("/api/drive/actions");
    for (const name of [undefined, "", "actions", "constructor", "__proto__", "toString", "coSync"])
      expect(editorRoute(name)).toBeUndefined();
  });
});
