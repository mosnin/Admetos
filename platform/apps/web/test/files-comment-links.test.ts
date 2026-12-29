import { describe, expect, it, vi } from "vitest";
import type { Who } from "../src/client/collab";
import type { AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";
import { linkedBody, commentParts, inspectComment } from "../src/pages/files/comment-links";
import { plainComment } from "../src/pages/files/comment-position";

const workspace = "org_example",
  person = "usr_robin",
  actor = { workspace, person };
const file = (suffix: string) =>
  ({
    id: "fil_" + suffix.repeat(16),
    versionId: "ver_" + suffix.repeat(16),
    app: "drive",
    name: "Private notes " + suffix + ".md",
  }) as DriveItem;
const doc = file("a"),
  other = file("b"),
  host = file("c").id;
const files = [
  { item: doc, pin: true },
  { item: other, pin: false },
];
const people: Who[] = [
  { id: "usr_lena", name: "Lena", kind: "person" },
  { id: "agt_writer01", name: "Writer", kind: "agent" },
];
const note = "Look at these, @[Lena](usr_lena) @[Writer](agt_writer01)";
function example() {
  const sharing = vi.fn();
  const current = { ...doc };
  const audience: string[] = [];
  const client = {
    viewer: async () => ({ workspace: { id: workspace }, person: { id: person } }),
    driveFile: async (id: string) => ({ item: id === doc.id ? current : other, version: 1 }),
    driveShare: sharing,
    files: async ({ op, id, user, agent }: { op: string; id: string; user?: string; agent?: string }) => {
      if (op === "sharing") return { canShare: true, audience };
      if (op !== "access") throw new Error(op);
      if (id === host) return { role: user || agent ? "commenter" : "editor" };
      if (agent && id === doc.id) throw new Error("Access hidden");
      return { role: user && id === other.id ? "none" : "viewer" };
    },
  } as unknown as AdmetosClient;
  return { client, sharing, current, audience };
}

describe("Files discussion attachments", () => {
  it("keeps identifiers and selected revisions without names, storage keys or bearer links", () => {
    const body = linkedBody(note, workspace, files);
    expect(commentParts(body)).toEqual({
      text: note,
      links: [
        { workspace, id: doc.id, version: doc.versionId },
        { workspace, id: other.id },
      ],
    });
    expect(body).not.toContain("Private");
    expect(plainComment(body)).toBe("Look at these, @Lena @Writer · 2 linked files");
    expect(body).not.toMatch(/(token|https|secret|grant|key)/i);
    expect(commentParts(linkedBody("", workspace, files)).links).toHaveLength(2);
    const link = body.split("\n")[1]!;
    for (const value of [
      "Try " + link,
      "https://example.com" + link,
      link + "&token=123",
      link + "#fragment",
      link + "\nmore text",
      link + "&workspace=org_other",
    ]) {
      expect(commentParts(value)).toEqual({ text: value, links: [] });
    }
  });
  it("rejects duplicate, missing, malformed, oversized and excessive entries", () => {
    for (const value of [
      [],
      [...files, ...files],
      Array(5).fill(files[0]),
      [{ item: { ...doc, id: "fil_broken" }, pin: true }],
      [{ item: { ...doc, versionId: undefined }, pin: false }],
    ]) {
      expect(() => linkedBody("", workspace, value)).toThrow();
    }
    expect(() => linkedBody("a".repeat(9999), workspace, files)).toThrow(/Shorten/);
  });
  it("checks people and agents separately without granting rights or trusting mention labels", async () => {
    const { client, sharing } = example();
    const review = await inspectComment(
      client,
      host,
      note.replace("Lena", "Someone else") + " @[Unknown](usr_wrong) @[Me](usr_robin)",
      files,
      people,
      actor,
    );
    expect(review.people).toEqual(people.map((who) => ({ who, room: "open" })));
    expect(review.unchecked).toBe(1);
    expect(review.files.map((f) => f.access)).toEqual([
      ["open", "unknown"],
      ["none", "open"],
    ]);
    expect(sharing).not.toHaveBeenCalled();
  });
  it("stops when actor, name, version, lifecycle or policy changes", async () => {
    const { client, current, audience } = example();
    const verify = () => inspectComment(client, host, note, files, people, actor);
    await expect(inspectComment(client, host, note, files, people, { workspace, person: "usr_else" })).rejects.toThrow(/account/);
    for (const change of [
      { name: "Changed" },
      { versionId: other.versionId },
      { limited: "child" },
      { trashedAt: "yesterday" },
      { app: "elsewhere" },
    ]) {
      Object.assign(current, change);
      await expect(verify()).rejects.toThrow();
      delete current.trashedAt;
      delete current.limited;
      Object.assign(current, doc);
    }
    audience.push("share");
    await expect(verify()).rejects.toThrow(/linked/);
    expect((await inspectComment(client, host, note, [], people, actor)).files).toEqual([]);
  });
});
