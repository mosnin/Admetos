import { describe, it, expect } from "vitest";
import {
  anomaly,
  canonical,
  excluded,
  looksBinary,
  parseExclusions,
  pathError,
  pathKey,
  plan,
  sizes,
  type Cloud,
  type Node,
  type Last,
} from "../src/pages/files/sync/plan";
const local = (path = "Example.md", hash = "one", folder = false): Node => ({ path, folder, hash, bytes: 5, updated: 2 });
const remote = (path = "Example.md", hash = "one", folder = false): Cloud => ({
  ...local(path, hash, folder),
  id: path,
  version: "v1",
  writable: true,
  parent: "folder",
});
const last = (path = "Example.md"): Last => ({ path: pathKey(path), id: path, version: "v1", hash: "one" });
describe("Review folder sync", () => {
  it("distinguishes independent edits, simultaneous edits, unmatched contents and identical copies", () => {
    const row = (a: string, b: string, base = true) =>
      plan([local(undefined, a)], [remote(undefined, b)], base ? [last()] : [], "both", true).rows[0]!;
    expect(row("two", "one")).toMatchObject({ kind: "localEdit", suggest: "push" });
    expect(row("one", "two")).toMatchObject({ kind: "remoteEdit", suggest: "pull" });
    expect(row("two", "three").kind).toEqual("conflict");
    expect(row("two", "three").suggest).toBeUndefined();
    expect(row("two", "two", false).kind).toEqual("same");
    const conflict = row("one", "two", false);
    expect(conflict.kind).toEqual("conflict");
    expect(conflict.allowed).toContain("both");
    expect(sizes([conflict], new Map([[conflict.key, "both"]]))).toEqual({ count: 1, push: 5, pull: 5, backup: 5, updates: 1 });
    expect(plan([local()], [{ ...remote(undefined, "two"), id: "new" }], [last()], "both", true).rows[0]!.kind).toBe("conflict");
  });
  it("never propagates disappearance or restores a removed file blindly", () => {
    const restored = plan([], [remote()], [last()], "both", true).rows[0]!;
    expect(restored).toMatchObject({ kind: "restore", allowed: ["pull"] });
    expect(restored.suggest).toBeUndefined();
    const orphan = plan([local()], [], [last()], "both", true).rows[0]!;
    expect(orphan).toMatchObject({ kind: "orphan", allowed: [] });
    expect(orphan.suggest).toBeUndefined();
    expect(plan([local()], [], [], "receive", true).rows[0]!.allowed).toEqual([]);
    expect(plan([], [remote()], [], "backup", true).rows[0]!.allowed).toEqual([]);
    expect(plan([local()], [], [], "both", false).rows[0]!.allowed).toEqual([]);
  });
  it("blocks ambiguous parents, case and Unicode collisions, device names and unsafe file types", () => {
    const { rows } = plan(
      [local("Work", undefined, true), local("Work/A.txt")],
      [remote("WORK", undefined, true), remote("Work/B.txt")],
      [],
      "both",
      true,
    );
    expect(rows.every((r) => r.kind === "blocked")).toBe(true);
    expect(canonical("Renée")).toEqual(canonical("Rene\u0301e"));
    expect(plan([], [remote("Renée"), remote("Rene\u0301e")], [], "both", true).rows[0]!.kind).toBe("blocked");
    for (const name of [
      "./a",
      "../escape",
      "name\\file",
      "a:b",
      "COM1.txt",
      ".env",
      "folder/../a",
      "a.url",
      "file.lnk",
      "x.cmd",
      "con",
      "id_rsa",
      "odd ",
      "folder/abc\u202ereport",
    ])
      expect(pathError(name)).toBeTruthy();
    for (const name of ["notes/Report.docx", "Projects/Play.ts", "Movie.mp4", "zip-file.zip"]) expect(pathError(name)).toBe("");
    const rules = parseExclusions("Temporary, *.zip");
    expect(excluded("temporary", rules)).toBe(true);
    expect(excluded("Source.ZIP", rules)).toBe(true);
    expect(excluded("file.mp4", rules)).toBe(false);
    expect(excluded(".git", rules)).toBe(true);
    expect(() => parseExclusions("a/**")).toThrow();
  });
  it("flags bursts, likely encrypted renames, missing trees and binary content replacing text", () => {
    const list = Array.from({ length: 20 }, (_, i) => "File" + i + ".txt");
    const review = plan(
      list.map((path) => local(path, "two")),
      list.map((path) => remote(path)),
      list.map(last),
      "both",
      true,
    );
    expect(review.signals.changed).toBe(20);
    expect(review.reason).toMatch(/changed/);
    expect(anomaly({ ...review.signals, changed: 1 })).toBe("");
    expect(
      plan(
        list.map((p) => local(p)),
        [],
        list.map(last),
        "both",
        true,
      ).reason,
    ).toMatch(/missing/);
    const suspect = plan([local("Invoices.locked")], [], [], "both", true);
    expect(suspect.reason).toMatch(/Unusual/);
    expect(suspect.rows[0]!.allowed).toEqual([]);
    expect(looksBinary("x.txt", new Uint8Array(512))).toBe(true);
    expect(looksBinary("x.txt", new Uint8Array(512).fill(65))).toBe(false);
    expect(looksBinary("x.bin", new Uint8Array(512))).toBe(false);
  });
});

import { Digest } from "../src/pages/files/sync/disk";
import { fileDigests } from "../src/pages/files/import-reader";
describe("Device stream verification", () => {
  it.each([0, 301, 8388608, 8388609, 16777216])("matches cloud multipart storage for %i bytes independently of stream chunks", async (n) => {
    const contents = new Uint8Array(n);
    for (let i = 0; i < n; i += 2047) contents[i] = i % 251;
    const expected = await fileDigests(new Blob([contents]), new AbortController().signal);
    const hash = new Digest(n);
    for (let i = 0; i < n; i += 65807) hash.push(contents.subarray(i, i + 65807));
    expect(hash.finish()).toBe(expected.storage);
    hash.clear();
  });
  it("checks the exact byte count in both directions", () => {
    expect(() => new Digest(1).push(new Uint8Array(2))).toThrow();
    expect(() => new Digest(2).finish()).toThrow();
  });
});
