import { describe, it, expect } from "vitest";
import { fileRoomId } from "@admetos/collab/files";
import { plainComment, positionLabel, timelineGroups } from "../src/pages/files/comment-position";
import { toNotices } from "../src/client/collab";

describe("trusted file comments in the inbox and chat", () => {
  const file = "fil_aBcDeF1234567890";
  const room = fileRoomId(file)!;
  const threadId = "th_1234567890123456";
  const note = { id: "notice", kind: "thread", threadId, updatedAt: 42, activity: [{ by: "usr_ada", reason: "mention" as const, at: 1 }] };
  const data = { kind: "file", ref: "fil_0A00000000000000", title: "Spoofed" };
  it("resolves a file room without relying on a partial roster or supplied label", () => {
    const expected = { kind: "file", id: file, title: "", threadId };
    expect(toNotices([{ ...note, roomId: room }], new Map())[0]?.subject).toEqual(expected);
    expect(toNotices([{ ...note, roomId: room }], new Map([[room, { id: room, metadata: data }]]))[0]?.subject).toEqual(expected);
  });
  it("does not present a product card or ordinary room as an authenticated file comment", () => {
    const test = toNotices(
      [
        { ...note, roomId: "ordinary" },
        { ...note, roomId: room, kind: "$custom", data },
      ],
      new Map([["ordinary", { id: "ordinary", metadata: data }]]),
    );
    expect(test.map((n) => n.subject)).toEqual([null, null]);
  });
});

describe("file review locations", () => {
  it("names the same cell, region and frame in the activity list and the reader", () => {
    expect(positionLabel({ cell: { tab: 1, row: 4, column: 28 } }, false)).toBe("Sheet 2 · AC5");
    expect(positionLabel({ surface: "slide", page: 4, region: { x: 0, y: 5, width: 15, height: 42, rotation: 0 } }, false)).toBe(
      "Slide 4 · Marked area",
    );
    expect(positionLabel({ page: 6 }, false)).toBe("Page 6");
    expect(positionLabel({ timeMs: 0 }, false)).toBe("0:00");
    expect(positionLabel({ timeMs: 3712999 }, false)).toBe("1:01:52");
    expect(plainComment("See @[Lena](usr_lena) and @[Sam Lee](agent:team.one)")).toBe("See @Lena and @Sam Lee");
  });

  it("groups nearby times into non-overlapping buttons without losing timestamps", () => {
    const times = [0, 0, 200, 3100, 3500, 6000, 10000, 11000];
    expect(timelineGroups(times, 10000, 100)).toEqual([
      { pct: 0, indices: [0, 1, 2, 3, 4] },
      { pct: 60, indices: [5] },
      { pct: 100, indices: [6] },
    ]);
    expect(timelineGroups(times, 10000, 1000).map((g) => g.indices)).toEqual([[0, 1, 2], [3], [4], [5], [6]]);
    expect(timelineGroups(times, Infinity, 50)).toEqual([]);
    expect(timelineGroups(times, 0, 50)).toEqual([]);
  });
});
