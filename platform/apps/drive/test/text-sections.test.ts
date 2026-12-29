import { describe, expect, it } from "vitest";
import {
  createFolder,
  writeFile,
  getFile,
  search,
  share,
  sweep,
  unshare,
  indexFile,
  indexStatus,
  trash,
  restoreVersion,
  purge,
  renameFile,
} from "../src/drive.js";
import { firstTextBytes, sectionBytes, searchableBytes, indexSections, continueSections } from "../src/text-sections.js";
import { library } from "../src/library.js";
import { ADA, BOB, ORG, AGENT, agent, person, text, world } from "./harness.js";
const owner = person(ADA),
  bob = person(BOB),
  bot = agent(),
  mine = { kind: "private" as const, userId: ADA };
const long = (size = 2 * 1024 ** 2 + 100) => {
  const data = new Uint8Array(size).fill(32);
  data.set(text("Caraway and evergreen"), 0);
  data.set(text("basil"), 40960);
  data.set(text("Summit café northern iceland"), firstTextBytes - 10);
  data.set(text("source crystal library"), firstTextBytes + sectionBytes - 7);
  data.set(text("blueberry cinema"), firstTextBytes + sectionBytes + 300);
  data.set(text("walnut autumn"), size - 60);
  return data;
};
async function setup(bytes = long()) {
  const w = world(),
    d = w.drive;
  const root = await createFolder(d, owner, { space: mine, parentId: null, name: "Journal" });
  const input = { space: mine, folderId: root.id, name: "Observations.txt", bytes };
  const save = (replaceFileId?: string, body?: Uint8Array) =>
    writeFile(d, owner, { ...input, ...(replaceFileId ? { replaceFileId } : {}), ...(body ? { bytes: body } : {}) });
  const listing = (query: string, p = owner, exclude: string[] = []) =>
    library(d, p, { view: "search", query, browse: { sort: "default", ascending: true }, filters: { exclude } });
  const ids = async (query: string, p = owner) => (await search(d, p, query)).map((f) => f.id);
  const counts = () =>
    w.raw
      .prepare(
        "SELECT (SELECT count(*) FROM files_search_tail) jobs, (SELECT count(*) FROM files_search_piece) pieces, (SELECT count(*) FROM file_text_more) docs",
      )
      .get();
  return { ...w, d, save, listing, ids, counts, root };
}

describe("Long text in Files", () => {
  it("finds the end of the file and exact phrases across section boundaries, with snippets and grants", async () => {
    const { d, save, listing, ids, counts, root } = await setup();
    const f = await save();
    expect(await indexStatus(d, owner, f.id)).toMatchObject({ status: "text", bytes: f.bytes, goal: f.bytes, max: searchableBytes });
    expect(counts()).toEqual({ jobs: 1, pieces: 7, docs: 7 });
    for (const q of [
      "caraway",
      "basil",
      '"Summit cafe northern"',
      '"source crystal library"',
      "blueberry",
      "walnut",
      "evergreen walnut",
      "cinema autumn",
      "Observations blueberry",
    ]) {
      expect(await ids(q), q).toEqual([f.id]);
      const out = await listing(q);
      expect(out.order, q).toEqual([f.id]);
      expect(out.snippets?.[f.id], q).toBeTruthy();
      expect((await listing(q, bob)).total).toBe(0);
      expect(await ids(q, bob)).toEqual([]);
      expect(await ids(q, bot)).toEqual([]);
    }
    expect((await listing('"evergreen walnut"')).total).toBe(0);
    expect((await listing("basil", owner, ["walnut"])).total).toBe(0);
    expect((await listing("walnut", owner, ["cinema autumn"])).total).toBe(0);
    const granted = await share(d, owner, root.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    const other = await share(d, owner, f.id, { role: "viewer", grantee: { kind: "agent", agentId: AGENT.id } });
    expect(await ids("walnut", bob)).toEqual([f.id]);
    expect(await ids("walnut", bot)).toEqual([f.id]);
    expect((await listing("autumn", bob)).snippets?.[f.id]).toContain("walnut autumn");
    await unshare(d, owner, granted.shareId);
    await unshare(d, owner, other.shareId);
    expect(await ids("autumn", bob)).toEqual([]);
    expect(await ids("autumn", bot)).toEqual([]);
    expect((await listing("autumn", bob)).snippets).toBeUndefined();
  });
  it("invalidates sections at replacement, reindexes a restored revision and cleans up on purge", async () => {
    const { d, ids, save, counts } = await setup();
    const old = await save();
    await renameFile(d, owner, old.id, "Observations.txt");
    await Promise.all([indexFile(d, old.id), indexFile(d, old.id)]);
    expect(counts()).toMatchObject({ pieces: 7 });
    const current = await save(old.id, text("tomorrow"));
    expect(counts()).toEqual({ jobs: 0, pieces: 0, docs: 0 });
    expect(await ids("walnut")).toEqual([]);
    await restoreVersion(d, owner, current.id, old.versionId);
    expect(await ids("walnut")).toEqual([current.id]);
    expect(counts()).toMatchObject({ pieces: 7 });
    await trash(d, owner, current.id);
    expect(await ids("walnut")).toEqual([]);
    await purge(d, owner, current.id);
    expect(counts()).toEqual({ jobs: 0, pieces: 0, docs: 0 });
  });
  it("prevents a late index write after replacement, rename or permanent deletion, even if its Worker then stops", async () => {
    const { d, raw, ids, save } = await setup();
    const initial = await save(undefined, text("former"));
    const delayed = () => d.text.put(ORG, initial.id, initial.name, "oldword", { version: initial.versionId, stamp: "" });
    const newest = await save(initial.id, text("snowflakes"));
    await delayed();
    expect(await ids("snowflakes")).toEqual([initial.id]);
    expect(await ids("oldword")).toEqual([]);
    await renameFile(d, owner, newest.id, "Today.txt");
    const beforeRename = () => d.text.put(ORG, newest.id, initial.name, "wrongword", { version: newest.versionId, stamp: "" });
    await beforeRename();
    expect(await ids("Today")).toEqual([initial.id]);
    expect(await ids("wrongword")).toEqual([]);
    await trash(d, owner, initial.id);
    await purge(d, owner, initial.id);
    await delayed();
    await beforeRename();
    expect(raw.prepare("SELECT count(*) n FROM file_text WHERE file_id=?").get(initial.id)).toMatchObject({ n: 0 });
  });
  it("retains no excerpts from an obsolete version when the new index fails and recovers on retry", async () => {
    const { d, save, raw, listing, ids, counts, clock } = await setup();
    const f = await save();
    const write = d.text.put;
    d.text.put = async () => {
      throw new Error("offline");
    };
    const updated = await save(f.id, text("Replacement"));
    expect(updated.versionId).not.toEqual(f.versionId);
    expect((await getFile(d, owner, f.id)).file.versionId).toEqual(updated.versionId);
    expect(counts()).toEqual({ jobs: 0, pieces: 0, docs: 0 });
    expect(await ids("Caraway")).toEqual([]);
    expect((await listing("walnut")).total).toBe(0);
    expect(raw.prepare("SELECT indexed_version,excerpt FROM file WHERE id=?").get(f.id)).toEqual({
      indexed_version: null,
      excerpt: "Replacement",
    });
    expect(await indexStatus(d, owner, f.id)).toMatchObject({ status: "pending", bytes: 0 });
    await sweep(d);
    expect(raw.prepare("SELECT index_failures FROM file WHERE id=?").get(f.id)).toEqual({ index_failures: 1 });
    for (let i = 0; i < 2; i++) {
      clock.t += 6 * 60000;
      await sweep(d);
    }
    expect(await indexStatus(d, owner, f.id)).toMatchObject({ status: "name", bytes: 0, interrupted: true });
    d.text.put = write;
    clock.t += 6 * 60000;
    await sweep(d);
    expect(await ids("Replacement")).toEqual([]);
    expect(await indexStatus(d, owner, f.id, true)).toMatchObject({ status: "text", bytes: 11 });
    expect(await ids("Replacement")).toEqual([f.id]);
  });
  it("automatically reindexes saved text without a second upload", async () => {
    const { d, save, ids, clock } = await setup();
    const write = d.text.put;
    d.text.put = async () => {
      throw new Error("offline");
    };
    const saved = await save(undefined, text("pitchfork"));
    expect(await ids("pitchfork")).toEqual([]);
    clock.t += 6 * 60000;
    d.text.put = write;
    await sweep(d);
    expect(await ids("pitchfork")).toEqual([saved.id]);
    expect((await getFile(d, owner, saved.id)).file.versionId).toEqual(saved.versionId);
  });
  it("resumes at the committed section and pauses on repeated range failures until explicitly retried", async () => {
    const { d, save, ids, counts, clock, blobs } = await setup();
    const read = blobs.get.bind(blobs);
    const offsets: number[] = [];
    let interrupt = true;
    blobs.get = async (key, range) => {
      if (range?.offset && range.offset > firstTextBytes) {
        offsets.push(range.offset);
        if (interrupt) throw new Error("Interrupted");
      }
      return read(key, range);
    };
    const f = await save();
    expect(await indexStatus(d, owner, f.id)).toMatchObject({ status: "pending", bytes: firstTextBytes + 4 * sectionBytes });
    expect(counts()).toMatchObject({ pieces: 4, docs: 4 });
    expect(await ids("blueberry")).toEqual([f.id]);
    expect(await ids("walnut")).toEqual([]);
    for (let i = 0; i < 3; i++) {
      clock.t += 6 * 60000;
      await continueSections(d);
    }
    expect(await indexStatus(d, owner, f.id)).toMatchObject({ status: "partial", interrupted: true });
    expect(offsets).toHaveLength(3);
    interrupt = false;
    expect(await indexStatus(d, owner, f.id, true)).toMatchObject({ status: "text", bytes: f.bytes });
    expect(new Set(offsets).size).toEqual(1);
    expect(await ids("walnut")).toEqual([f.id]);
  });
  it("finishes cleanly if the file is replaced after a range was read but before a page commits", async () => {
    const { d, save, counts, ids, blobs } = await setup();
    const read = blobs.get.bind(blobs);
    let changed = false;
    blobs.get = async (key, range) => {
      const r = await read(key, range);
      if (range?.offset && !changed) {
        changed = true;
        const row = await d.db.prepare("SELECT id FROM file WHERE name='Observations.txt'").first<{ id: string }>();
        await save(row!.id, text("Monday"));
      }
      return r;
    };
    const file = await save();
    expect(changed).toBe(true);
    expect(counts()).toEqual({ jobs: 0, pieces: 0, docs: 0 });
    expect((await getFile(d, owner, file.id)).file.version).toBe(2);
    expect(await ids("monday")).toEqual([file.id]);
    expect(await ids("walnut")).toEqual([]);
  });
  it("indicates partial coverage beyond 8 MiB without blocking storage", async () => {
    const b = long(searchableBytes + 128);
    b.set(text("boundedinclusion"), searchableBytes - 40);
    const { save, d, ids, counts } = await setup(b);
    const f = await save();
    expect(await indexStatus(d, owner, f.id)).toMatchObject({
      status: "partial",
      bytes: searchableBytes,
      max: searchableBytes,
      interrupted: false,
    });
    expect(await ids("boundedinclusion")).toEqual([f.id]);
    expect(await ids("walnut")).toEqual([]);
    expect(counts()).toMatchObject({ pieces: 30, docs: 30 });
    await indexSections(d, f.id, f.versionId);
    expect(counts()).toMatchObject({ pieces: 30 });
  });
});

describe("Common content matches", () => {
  it("pages beyond 500 matches, excludes private hits before the limit, and rechecks inherited access", async () => {
    const { d, root, raw, ids, clock } = await setup();
    const hidden = await createFolder(d, owner, { name: "Hidden", space: mine, parentId: null });
    const add = raw.prepare(
      "INSERT INTO file(id,org_id,space_kind,space_ref,folder_id,name,version,version_id,media_type,bytes,sha256,scan,created_by_type,created_by,created_at,updated_at,indexed_version) VALUES (?,?, 'private',?,?,?,1,?,'text/plain',20,?,'clean','user',?,?,?,?)",
    );
    const doc = raw.prepare("INSERT INTO file_text(name,body,file_id,org_id) VALUES (?,'Shared metronome passage',?,?)");
    const visible: string[] = [];
    raw.exec("BEGIN");
    for (let i = 0; i < 1234; i++) {
      const key = String(i).padStart(22, "0"),
        name = "Entry " + i + ".txt",
        id = "fil_" + key;
      const folder = i < 603 ? root : hidden;
      if (i < 603) visible.push(id);
      add.run(id, ORG, ADA, folder.id, name, "ver_" + key, key.padStart(64, "0"), ADA, clock.t + i, clock.t + i, "ver_" + key);
      doc.run(name, id, ORG);
    }
    raw.exec("INSERT INTO files_search_locator(doc,file_id) SELECT rowid,file_id FROM file_text;COMMIT");
    const { shareId } = await share(d, owner, root.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    const other = await share(d, owner, root.id, { role: "viewer", grantee: { kind: "agent", agentId: AGENT.id } });
    const q = "metronome";
    const api = await ids(q, bob);
    expect(api).toEqual(visible.slice(-20).reverse());
    expect(await ids(q, bot)).toEqual(api);
    raw
      .prepare(
        `INSERT INTO files_delivery(org_id,target,scope,actions,revision,updated_at,updated_by)
      SELECT ?,id,'readers','["download"]',1,?,? FROM file WHERE folder_id=? AND updated_at>=?`,
      )
      .run(ORG, clock.t, ADA, root.id, clock.t + 28);
    const db = d.db;
    let reads = 0;
    d.db = {
      prepare(sql: string) {
        reads++;
        return db.prepare(sql);
      },
      batch: db.batch.bind(db),
    } as D1Database;
    expect(await ids(q, bot)).toEqual(visible.slice(8, 28).reverse());
    expect(reads).toBeLessThan(110);
    d.db = db;
    raw.exec("DELETE FROM files_delivery");
    const paged: string[] = [];
    let cursor: string | undefined;
    let first: string | undefined;
    do {
      const page = await library(d, bob, {
        view: "search",
        query: q,
        browse: { sort: "default", ascending: true },
        ...(cursor ? { cursor } : {}),
      });
      expect(page.total).toBe(603);
      for (const id of page.order!) {
        expect(page.snippets?.[id]).toBe("Shared metronome passage");
        paged.push(id);
      }
      cursor = page.cursor;
      first ??= cursor;
    } while (cursor && paged.length < 700);
    expect(paged.sort()).toEqual(visible);
    await unshare(d, owner, shareId);
    await unshare(d, owner, other.shareId);
    expect(await ids(q, bob)).toEqual([]);
    expect(await ids(q, bot)).toEqual([]);
    expect(
      (await library(d, bob, { view: "search", query: q, browse: { sort: "default", ascending: true }, cursor: first! })).files,
    ).toEqual([]);
  });
  it("continues after all candidates in a page fail the final permission check", async () => {
    const { d, save, ids, root } = await setup();
    const item = await save(undefined, text("readable"));
    await share(d, owner, root.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    const seen: number[] = [];
    d.text.query = async (_org, _term, limit, page) => {
      const offset = page?.offset ?? 0;
      seen.push(offset);
      if (offset < 560) return Array.from({ length: limit }, (_, i) => "fil_" + String(i + offset).padStart(22, "0"));
      return [item.id];
    };
    expect(await ids("readable", bob)).toEqual([item.id]);
    expect(seen.at(-1)).toBeGreaterThan(500);
  });
});
