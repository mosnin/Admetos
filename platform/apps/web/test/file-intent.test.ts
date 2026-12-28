import { describe, it, expect } from "vitest";
import { fileIntent } from "../src/pages/files/action-intent";
describe("Files command previews", () => {
  it("expresses only supported actions and recipients", () => {
    expect(fileIntent("Would you please organize these files?")).toEqual({ op: "move" });
    expect(fileIntent("Can you move these into the folder “Cash and carry”?")).toEqual({ op: "move", folderName: "Cash and carry" });
    expect(fileIntent("Put this file in 雪山")).toEqual({ op: "move", folderName: "雪山" });
    expect(fileIntent("Share this with Lena as a commenter")).toEqual({ op: "share", query: "Lena", role: "commenter" });
    expect(fileIntent("Share selected files with someone@example.test")).toEqual({ op: "share", query: "someone@example.test", role: "viewer" });
    expect(fileIntent("Share them with Lena Field as an editor")).toEqual({ op: "share", query: "Lena Field", role: "editor" });
    expect(fileIntent("Check these for sensitive data")).toEqual({ op: "classify" });
    expect(fileIntent("Find confidential files")).toEqual({ op: "classify" });
    expect(fileIntent("unstar these")).toEqual({ op: "unstar" });
    expect(fileIntent("Please star the selected files")).toEqual({ op: "star" });
  });
  it("rejects multi-action, exclusion, negation, unsupported and destructive requests", () => {
    for (const t of [
      "Don't share these with Robin",
      "delete this",
      "star everything in Files",
      "Move to A then share with B",
      "Share this with Joe, Lee",
      "Share with Lena except taxes",
      "Organize invoices",
      "Move these into X\nshare them",
      "approve everything",
    ])
      expect(fileIntent(t)).toBeUndefined();
  });
});
