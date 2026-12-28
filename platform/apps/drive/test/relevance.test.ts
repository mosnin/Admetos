import { describe, it, expect } from "vitest";
import { createFolder, share, unshare, writeFile, trash } from "../src/drive.js";
import { ADA, BOB, person, text, world } from "./harness.js";
import { library } from "../src/library.js";
import { corrections } from "../src/relevance.js";
import { ftsQuery } from "../src/search.js";
const me = person(ADA),
  other = person(BOB);
const mine = { kind: "private" as const, userId: ADA };
const browse = { sort: "default" as const, ascending: true };
describe("Search relevance", () => {
  it("ranks name, visible path, phrase and prefix hits, and honors explicit dates", async () => {
    const { drive, clock } = world();
    const root = await createFolder(drive, me, { space: mine, parentId: null, name: "Travel" });
    const upload = (name: string, body: string, folderId: string | null = null) => {
      clock.t += 1000;
      return writeFile(drive, me, { name, bytes: text(body), ...(folderId ? { folderId } : { space: mine }) });
    };
    const name = await upload("Travel budget", "Contents");
    const path = await upload("Budget.csv", "Totals", root.id);
    const phrase = await upload("Coversheet.txt", "The travel budget was updated");
    const loose = await upload("Annual.txt", "Plan travel and check budgets");
    const search = (q: string, b = browse) => library(drive, me, { query: q, view: "search", browse: b });
    const ranked = await search("travel budget");
    expect(ranked.order).toEqual([name.id, path.id, phrase.id, loose.id]);
    expect(ranked.matches).toEqual({
      [name.id]: "Exact name",
      [path.id]: "Folder and name",
      [phrase.id]: "Exact text",
      [loose.id]: "File contents",
    });
    expect((await search('"travel budget"')).order).toEqual([name.id, phrase.id]);
    expect((await search("travel/budget")).order).toContain(path.id);
    expect((await search('"travel budget" updated')).order).toEqual([phrase.id]);
    expect(
      (await library(drive, me, { query: "travel budget", view: "search", browse: { sort: "updated", ascending: false } })).order?.[0],
    ).toBe(loose.id);
  });
  it("does not infer a restricted parent from a file grant, even for workspace members", async () => {
    const { drive } = world();
    const folder = await createFolder(drive, me, { space: mine, parentId: null, name: "Licensing" });
    const f = await writeFile(drive, me, { folderId: folder.id, name: "Margins.txt", bytes: text("financial") });
    const shared = await share(drive, me, f.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const search = (query: string) => library(drive, other, { view: "search", query, browse });
    for (const term of ["Licensing/Margins", "Licensing margins", "Licensign"]) {
      const result = await search(term);
      expect(result.order).toEqual([]);
      expect(result.suggestion).toBeUndefined();
    }
    expect((await search("margnis")).suggestion).toBe("Margins");
    expect((await search('"margnis"')).suggestion).toBeUndefined();
    await unshare(drive, me, shared.shareId);
    expect((await search("margnis")).suggestion).toBeUndefined();
    expect((await search("financial")).matches).toBeUndefined();
  });
  it("limits suggestions to eligible records and does not use text contents as suggestions", async () => {
    const { drive } = world();
    const f = await writeFile(drive, me, { space: mine, name: "Seasonal notes.txt", bytes: text("Pomegranate") });
    const ask = (query: string, folder = false) =>
      library(drive, me, { view: "search", query, browse, ...(folder ? { filters: { type: "folder" as const } } : {}) });
    expect((await ask("seasonla notes")).suggestion).toBe("Seasonal notes");
    expect((await ask("seasonla", true)).suggestion).toBeUndefined();
    expect((await ask("pomegrnate")).suggestion).toBeUndefined();
    expect((await ask("seas")).suggestion).toBeUndefined();
    await trash(drive, me, f.id);
    expect((await ask("seasonla")).suggestion).toBeUndefined();
  });
  it("treats syntax as user text and limits each token and phrase", () => {
    expect(ftsQuery('"revenue projection" OR cash')).toBe('"revenue projection" "or"* "cash"*');
    expect(ftsQuery(':"-;"')).toBeNull();
    expect(ftsQuery("a b c d e f g h i")).not.toContain("i");
    const rows = [{ id: "i", name: "Résumé.pdf" }];
    expect(corrections("Résmué", rows)[0]?.query).toBe("Résumé");
    expect(corrections("wrong", rows)).toEqual([]);
  });
});
