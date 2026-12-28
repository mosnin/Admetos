import { describe, it, expect } from "vitest";
import { fileRoomId } from "@admetos/collab/files";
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
