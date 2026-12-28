import { describe, expect, it } from "vitest";
import { buildCompensatingCall, DRIVE_COPY_MAX_ITEMS, DRIVE_TOOLS, driveUrn } from "@admetos/contracts";
import { applyBulkPlan, copyFile, createFolder, getFile, listFolder, planCopy, purge, purgeCheck, readContent, share, streamSelection, trash, unshare, writeFile, zipUrl, ZIP_NOTE } from "../src/drive.js";
import { command } from "../src/commands.js";
import type { ArchivePlan } from "@admetos/contracts";
import { crc32, zipStream } from "../src/zip.js";
import { ADA, AGENT, agent, BOB, CAROL, http, ORG, person, text, world } from "./harness.js";

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
const body = async (r: { object: { body: ReadableStream<Uint8Array> } }) => new TextDecoder().decode(await new Response(r.object.body).arrayBuffer());

/** A stored-only zip's entries, read back through its central directory, each checked against its CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const out = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 20, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const localName = v.getUint16(local + 26, true);
    const data = bytes.subarray(local + 30 + localName, local + 30 + localName + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, new TextDecoder().decode(data));
    at += 46 + nameLen;
  }
  return out;
}

describe("copies (decision 20)", () => {
  it("copy a file as a new file reading the same bytes, counting them once, with an event and an audit row", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "plan.txt", bytes: text("the plan") });
    const used = w.usageRow()!.used_bytes;
    const c = await copyFile(w.drive, person(ADA), f.id, { folderId: null });
    expect(c).toMatchObject({ name: "Copy of plan.txt", sha256: f.sha256, bytes: f.bytes, scan: "clean", version: 1 });
    expect(c.id).not.toBe(f.id);
    expect(w.usageRow()!.used_bytes).toBe(used);
    expect(await body(await readContent(w.drive, person(BOB), c.id))).toBe("the plan");
    expect(w.outbox().at(-1)).toMatchObject({ type: "com.admetos.drive.file.created", subject: driveUrn("file", c.id) });
    expect(w.audit().at(-1)).toMatchObject({ action: "file.copied", target: c.id });
    // Into another folder it keeps its name; shares stay with the original.
    await share(w.drive, person(ADA), f.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Out" });
    const c2 = await copyFile(w.drive, person(ADA), f.id, { folderId: dir.id });
    expect(c2.name).toBe("plan.txt");
    expect((await getFile(w.drive, person(ADA), c2.id)).shares).toEqual([]);
  });

  it("keep the bytes when the original is purged, and count them on the copy", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("keep me") });
    const c = await copyFile(w.drive, person(ADA), f.id, { folderId: null });
    await trash(w.drive, person(ADA), f.id);
    expect(await purgeCheck(w.drive, person(ADA), f.id)).toEqual({ lastCopy: false });
    expect(await purge(w.drive, person(ADA), f.id)).toEqual({ lastCopy: false });
    expect(w.usageRow()!.used_bytes).toBe(7);
    expect(await body(await readContent(w.drive, person(ADA), c.id))).toBe("keep me");
    await trash(w.drive, person(ADA), c.id);
    // The last copy: asked first, then purged, and nothing is left counted.
    expect(await purgeCheck(w.drive, person(ADA), c.id)).toEqual({ lastCopy: true });
    expect(await purge(w.drive, person(ADA), c.id)).toEqual({ lastCopy: true });
    expect(w.usageRow()!.used_bytes).toBe(0);
    expect([...w.blobs.objects.keys()].filter((k) => k.startsWith("o/"))).toEqual([]);
  });

  it("refuse what may not be copied: blocked, trashed, unreachable, another workspace's, or into a space out of reach", async () => {
    const w = world();
    const blocked = await writeFile(w.drive, person(ADA), { name: "bad.txt", bytes: text(EICAR) });
    await expect(copyFile(w.drive, person(ADA), blocked.id, { folderId: null })).rejects.toMatchObject({ code: "blocked" });
    const mine = await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "mine.txt", bytes: text("x") });
    await expect(copyFile(w.drive, person(BOB), mine.id, { folderId: null })).rejects.toMatchObject({ code: "not_found" });
    // Reading is enough to copy, but only into a space the copier may add to.
    await expect(copyFile(w.drive, person(BOB), mine.id, { folderId: null, space: { kind: "private", userId: ADA } })).rejects.toMatchObject({ code: "not_found" });
    const f = await writeFile(w.drive, person(ADA), { name: "f.txt", bytes: text("f") });
    await expect(copyFile(w.drive, person(BOB), f.id, { folderId: null, space: { kind: "private", userId: ADA } })).rejects.toMatchObject({ code: "forbidden" });
    const theirs = await copyFile(w.drive, person(BOB), f.id, { folderId: null, space: { kind: "private", userId: BOB } });
    expect(theirs.space).toEqual({ kind: "private", userId: BOB });
    await trash(w.drive, person(ADA), f.id);
    await expect(copyFile(w.drive, person(ADA), f.id, { folderId: null })).rejects.toMatchObject({ code: "conflict" });
    const guest = await writeFile(w.drive, person(ADA), { name: "g.txt", bytes: text("g") });
    const s = await share(w.drive, person(ADA, "admin"), guest.id, { grantee: { kind: "workspace", orgId: "org_other001" }, role: "viewer" });
    await expect(copyFile(w.drive, person(BOB, "member", "org_other001", { consent: s.shareId }), guest.id, { folderId: null })).rejects.toMatchObject({ code: "invalid" });
  });

  it("copy a folder by a plan applied exactly as planned, leaving out blocked files, and trash the folder it made on undo", async () => {
    const w = world();
    const top = await createFolder(w.drive, person(ADA), { parentId: null, name: "Project" });
    const sub = await createFolder(w.drive, person(ADA), { parentId: top.id, name: "Drafts" });
    await writeFile(w.drive, person(ADA), { folderId: top.id, name: "a.txt", bytes: text("a") });
    await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "b.txt", bytes: text("b") });
    await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "bad.txt", bytes: text(EICAR) });
    const changed = await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "c.txt", bytes: text("c") });
    const used = w.usageRow()!.used_bytes;
    const plan = await planCopy(w.drive, person(ADA), { folderId: top.id, into: { folderId: null } });
    expect(plan).toMatchObject({ folders: 2, files: 3, left: 1, count: 5 });
    // Planning makes nothing.
    expect((await listFolder(w.drive, person(ADA), { folderId: null })).folders.map((f) => f.name)).toEqual(["Project"]);
    await writeFile(w.drive, person(ADA), { name: "c.txt", bytes: text("c2"), replaceFileId: changed.id });
    const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: plan.count });
    expect(done.op).toBe("copy");
    // What it made, folders included.
    expect(done.applied).toHaveLength(4);
    expect(done.skipped).toEqual([{ file: changed.id, reason: "changed" }]);
    const root = await listFolder(w.drive, person(ADA), { folderId: null });
    const copy = root.folders.find((f) => f.name === "Copy of Project")!;
    expect(done.applied[0]).toBe(copy.id);
    expect(done.undo.count).toBe(1);
    const inCopy = await listFolder(w.drive, person(ADA), { folderId: copy.id });
    expect(inCopy.files.map((f) => f.name)).toEqual(["a.txt"]);
    const drafts = await listFolder(w.drive, person(ADA), { folderId: inCopy.folders[0]!.id });
    expect(drafts.files.map((f) => f.name)).toEqual(["b.txt"]);
    // The new version of c.txt counts its two bytes; the copies count none.
    expect(w.usageRow()!.used_bytes).toBe(used + 2);
    // Applying again answers the same; the undo trashes the folder it made, with everything in it, and nothing else.
    expect(await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: plan.count })).toEqual(done);
    const undo = await applyBulkPlan(w.drive, person(ADA), done.undo);
    expect(undo).toMatchObject({ op: "trash", applied: [copy.id] });
    expect((await listFolder(w.drive, person(ADA), { folderId: null })).folders.map((f) => f.name)).toEqual(["Project"]);
    const trashed = (n: string) => w.raw.prepare("SELECT trashed_at IS NOT NULL AS t, trashed_via AS via FROM file WHERE id = (SELECT id FROM file WHERE folder_id IN (SELECT id FROM folder WHERE id = ? OR parent_id = ?) AND name = ?)").get(copy.id, copy.id, n);
    expect(trashed("a.txt")).toEqual({ t: 1, via: copy.id });
    expect(trashed("b.txt")).toEqual({ t: 1, via: copy.id });
    expect((await listFolder(w.drive, person(ADA), { folderId: top.id })).files.map((f) => f.name)).toEqual(["a.txt"]);
    // And its own undo brings the folder back with what went with it.
    await applyBulkPlan(w.drive, person(ADA), undo.undo);
    expect((await listFolder(w.drive, person(ADA), { folderId: copy.id })).files.map((f) => f.name)).toEqual(["a.txt"]);
    expect(trashed("b.txt")).toEqual({ t: 0, via: null });
  });

  it("leave a copied folder alone on undo once it holds something the copy did not make", async () => {
    const w = world();
    const top = await createFolder(w.drive, person(ADA), { parentId: null, name: "Project" });
    const sub = await createFolder(w.drive, person(ADA), { parentId: top.id, name: "Drafts" });
    await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "b.txt", bytes: text("b") });
    const live = (folderId: string) => w.raw.prepare("SELECT count(*) AS n FROM file WHERE folder_id IN (SELECT id FROM folder WHERE id = ? OR parent_id = ?) AND trashed_at IS NULL").get(folderId, folderId) as { n: number };
    const copyOnce = async () => {
      const plan = await planCopy(w.drive, person(ADA), { folderId: top.id, into: { folderId: null } });
      const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: plan.count });
      const copy = done.applied[0]!;
      const drafts = (await listFolder(w.drive, person(ADA), { folderId: copy })).folders[0]!.id;
      return { done, copy, drafts };
    };
    // Someone else uploads into a folder the copy made: the undo skips the copy and trashes nothing in it.
    const one = await copyOnce();
    await writeFile(w.drive, person(BOB), { folderId: one.drafts, name: "bob.txt", bytes: text("bob") });
    const undone = await applyBulkPlan(w.drive, person(ADA), one.done.undo);
    expect(undone.applied).toEqual([]);
    expect(undone.skipped).toEqual([{ file: one.copy, reason: "changed_since" }]);
    expect(live(one.copy).n).toBe(2);
    expect(w.raw.prepare("SELECT count(*) AS n FROM folder WHERE trashed_at IS NOT NULL").get()).toEqual({ n: 0 });
    // A new subfolder, even an empty one, holds it back too.
    const two = await copyOnce();
    await createFolder(w.drive, person(BOB), { parentId: two.copy, name: "Bob's" });
    expect((await applyBulkPlan(w.drive, person(ADA), two.done.undo)).skipped).toEqual([{ file: two.copy, reason: "changed_since" }]);
    // Copy, undo, redo: the copy is still known to the next undo, so what was added after survives it.
    const four = await copyOnce();
    const undone4 = await applyBulkPlan(w.drive, person(ADA), four.done.undo);
    expect(undone4.applied).toEqual([four.copy]);
    const redone = await applyBulkPlan(w.drive, person(ADA), undone4.undo);
    expect(redone.applied).toEqual([four.copy]);
    const added = await writeFile(w.drive, person(BOB), { folderId: four.drafts, name: "later.txt", bytes: text("later") });
    expect((await applyBulkPlan(w.drive, person(ADA), redone.undo)).skipped).toEqual([{ file: four.copy, reason: "changed_since" }]);
    expect(w.raw.prepare("SELECT trashed_at FROM file WHERE id = ?").get(added.id)).toEqual({ trashed_at: null });
    // An undo or redo keeps the copy plan alive as long as itself; a copy whose plan is gone anyway is left alone.
    const five = await copyOnce();
    const expiry = (id: string) => (w.raw.prepare("SELECT expires_at FROM bulk_plan WHERE id = ?").get(id) as { expires_at: number }).expires_at;
    const undone5 = await applyBulkPlan(w.drive, person(ADA), five.done.undo);
    w.clock.t += 60_000;
    const redone5 = await applyBulkPlan(w.drive, person(ADA), undone5.undo);
    expect(expiry(five.done.plan)).toBeGreaterThanOrEqual(expiry(redone5.undo.plan));
    w.raw.prepare("DELETE FROM bulk_plan WHERE id = ?").run(five.done.plan);
    expect((await applyBulkPlan(w.drive, person(ADA), redone5.undo)).skipped).toEqual([{ file: five.copy, reason: "changed_since" }]);
    expect(live(five.copy).n).toBe(1);
    // With nothing added, the undo trashes the copy as before.
    const three = await copyOnce();
    expect((await applyBulkPlan(w.drive, person(ADA), three.done.undo)).applied).toEqual([three.copy]);
    expect(live(three.copy).n).toBe(0);
  });

  it("let a person copy what they can read anywhere they may add to, and keep an agent's copy in its source's space", async () => {
    const w = world();
    const mine = await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, name: "notes.txt", bytes: text("mine") });
    await share(w.drive, person(ADA), mine.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "viewer" });
    await share(w.drive, person(ADA), mine.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await expect(copyFile(w.drive, agent(), mine.id, { folderId: null })).rejects.toMatchObject({ code: "copy_widens" });
    expect(await copyFile(w.drive, person(BOB), mine.id, { folderId: null })).toMatchObject({ name: "notes.txt", space: { kind: "workspace" } });
    // A folder plan is refused the same way, and checked again when it is applied.
    const dir = await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "Mine" });
    await share(w.drive, person(ADA), dir.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "viewer" });
    await expect(planCopy(w.drive, agent(), { folderId: dir.id, into: { folderId: null } })).rejects.toMatchObject({ code: "copy_widens" });
    const ws = await createFolder(w.drive, person(ADA), { parentId: null, name: "Team" });
    await share(w.drive, person(ADA), ws.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "viewer" });
    const plan = await planCopy(w.drive, agent(), { folderId: ws.id, into: { folderId: null } });
    // The source has gone private since: the copy is refused when applied.
    w.raw.prepare("UPDATE folder SET space_kind = 'private', space_ref = ? WHERE id = ?").run(ADA, ws.id);
    const r = await applyBulkPlan(w.drive, agent(), { plan: plan.plan, digest: plan.digest, count: plan.count });
    expect(r).toMatchObject({ applied: [], skipped: [{ file: ws.id, reason: "copy_widens" }] });
  });

  it("bound a folder copy, refuse a copy into itself, and let only the planner apply it", async () => {
    const w = world();
    const top = await createFolder(w.drive, person(ADA), { parentId: null, name: "Big" });
    const inner = await createFolder(w.drive, person(ADA), { parentId: top.id, name: "In" });
    await expect(planCopy(w.drive, person(ADA), { folderId: top.id, into: { folderId: inner.id } })).rejects.toMatchObject({ code: "invalid" });
    const plan = await planCopy(w.drive, person(ADA), { folderId: top.id, into: { folderId: null } });
    await expect(applyBulkPlan(w.drive, person(BOB), { plan: plan.plan, digest: plan.digest, count: plan.count })).rejects.toMatchObject({ code: "not_found" });
    for (let i = 0; i < DRIVE_COPY_MAX_ITEMS; i++) await createFolder(w.drive, person(ADA), { parentId: inner.id, name: `f${i}` });
    await expect(planCopy(w.drive, person(ADA), { folderId: top.id, into: { folderId: null } })).rejects.toMatchObject({ code: "too_large" });
  });

  it("offer copy_file and plan_copy to agents, taken back by trashing the copy", async () => {
    const w = world();
    const h = await http(w);
    const token = await h.agentToken();
    const f = await writeFile(w.drive, agent(), { name: "a.md", bytes: text("# a") });
    const r = await h.tool(token, "copy_file", { file: f.urn });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ name: "Copy of a.md" });
    const decl = DRIVE_TOOLS.find((t) => t.name === "copy_file")!;
    const back = buildCompensatingCall(decl.compensation as never, { arguments: { file: f.urn }, result: r.structuredContent });
    expect(back).toEqual({ ok: true, call: { tool: "trash_file", arguments: { file: r.structuredContent.urn } } });
    const dir = await createFolder(w.drive, agent(), { parentId: null, name: "D" });
    const plan = (await h.tool(token, "plan_copy", { folder: dir.urn })).structuredContent;
    expect(plan).toMatchObject({ folders: 1, files: 0, count: 1 });
    const applied = await h.tool(token, "apply_bulk_plan", { plan: plan.plan, digest: plan.digest, count: plan.count });
    expect(applied.isError).toBeFalsy();
    expect(w.raw.prepare("SELECT count(*) AS n FROM folder WHERE org_id = ? AND name = 'Copy of D'").get(ORG)).toEqual({ n: 1 });
  });
});

describe("combined Files downloads", () => {
  it("includes empty directories, disambiguates names, and includes a file also inside the selected folder only once", async () => {
    const { drive } = world();
    const p = person(ADA);
    const a = await createFolder(drive, p, { name: "Notes", parentId: null });
    const b = await createFolder(drive, p, { name: "Notes", parentId: null });
    const c = await createFolder(drive, p, { name: "Nested", parentId: a.id });
    const f = await writeFile(drive, p, { name: "Summary.txt", folderId: c.id, bytes: text("first") });
    const g = await writeFile(drive, p, { name: "Summary.txt", folderId: c.id, bytes: text("second") });
    const other = await writeFile(drive, p, { name: "Plan", bytes: text("loose") });
    const response = await streamSelection(drive, p, [g.id, b.id, c.id, a.id, f.id, other.id]);
    const archive = unzip(new Uint8Array(await response.arrayBuffer()));
    expect([...archive.keys()].sort()).toEqual(["Notes/", "Notes (2)/", "Notes/Nested/", "Notes/Nested/Summary.txt", "Notes/Nested/Summary (2).txt", "Plan"].sort());
    expect([archive.get("Notes/Nested/Summary.txt"), archive.get("Notes/Nested/Summary (2).txt")].sort()).toEqual(["first", "second"]);
    expect(archive.get("Plan")).toBe("loose");
  });
  it("checks access before streaming, and skips a file if its folder grant ends before the next entry", async () => {
    const { drive } = world();
    const a = await createFolder(drive, person(ADA), { name: "Notes", parentId: null, space: { kind: "private", userId: ADA } });
    await writeFile(drive, person(ADA), { name: "Secret", folderId: a.id, bytes: text("unavailable") });
    const other = await writeFile(drive, person(BOB), { name: "Kept", bytes: text("available") });
    await expect(streamSelection(drive, person(BOB), [other.id, a.id])).rejects.toMatchObject({ code: "not_found" });
    const grant = await share(drive, person(ADA), a.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const response = await streamSelection(drive, person(BOB), [a.id, other.id]);
    await unshare(drive, person(ADA), grant.shareId);
    const archive = unzip(new Uint8Array(await response.arrayBuffer()));
    expect(archive.get("Kept")).toBe("available");
    expect(archive.has("Notes/Secret")).toBe(false);
    expect(archive.get(ZIP_NOTE)).toContain("Notes/Secret");
  });
});

describe("folder downloads (decision 21)", () => {
  it("zip what the caller may read, name what was left out, and serve it only under its signature", async () => {
    const w = world();
    const h = await http(w);
    const top = await createFolder(w.drive, person(ADA), { parentId: null, name: "Pack" });
    const sub = await createFolder(w.drive, person(ADA), { parentId: top.id, name: "Notes" });
    await writeFile(w.drive, person(ADA), { folderId: top.id, name: "a.txt", bytes: text("alpha") });
    await writeFile(w.drive, person(ADA), { folderId: top.id, name: "a.txt", bytes: text("again") });
    await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "ü.md", bytes: text("über") });
    await writeFile(w.drive, person(ADA), { folderId: sub.id, name: "bad.txt", bytes: text(EICAR) });
    const gone = await writeFile(w.drive, person(ADA), { folderId: top.id, name: "gone.txt", bytes: text("x") });
    const z = await zipUrl(w.drive, person(BOB), top.id);
    expect(z).toMatchObject({ files: 4, left: 1 });
    await trash(w.drive, person(ADA), gone.id);
    const res = await h.req(z.url.replace("https://drive.test", ""));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain("Pack.zip");
    const files = unzip(new Uint8Array(await res.arrayBuffer()));
    expect([...files.keys()]).toEqual(["a.txt", "a (2).txt", "Notes/ü.md", ZIP_NOTE]);
    expect([files.get("a.txt"), files.get("a (2).txt")].sort()).toEqual(["again", "alpha"]);
    expect(files.get("Notes/ü.md")).toBe("über");
    expect(files.get(ZIP_NOTE)).toContain("Notes/bad.txt");
    expect(files.get(ZIP_NOTE)).toContain("gone.txt");
    expect((await h.req(z.url.replace("https://drive.test", "").replace(/sig=.*/, "sig=00"))).status).toBe(404);
    w.clock.t += 301_000;
    expect((await h.req(z.url.replace("https://drive.test", ""))).status).toBe(404);
  });

  it("rename a file named like the note, never the note", async () => {
    const w = world();
    const h = await http(w);
    const top = await createFolder(w.drive, person(ADA), { parentId: null, name: "Pack" });
    await writeFile(w.drive, person(ADA), { folderId: top.id, name: ZIP_NOTE, bytes: text("mine") });
    await writeFile(w.drive, person(ADA), { folderId: top.id, name: "bad.txt", bytes: text(EICAR) });
    const z = await zipUrl(w.drive, person(ADA), top.id);
    const files = unzip(new Uint8Array(await (await h.req(z.url.replace("https://drive.test", ""))).arrayBuffer()));
    expect(files.get("Left out (2).txt")).toBe("mine");
    expect(files.get(ZIP_NOTE)).toContain("bad.txt");
  });

  it("pull one piece at a time, so a slow reader holds back the files it has not read", async () => {
    let pulled = 0;
    const source = () => {
      let n = 0;
      return new ReadableStream<Uint8Array>(
        {
          pull(c) {
            pulled++;
            if (n++ < 20) c.enqueue(new Uint8Array(1024));
            else c.close();
          },
        },
        { highWaterMark: 0 },
      );
    };
    const entries = Array.from({ length: 3 }, (_, i) => ({ path: `f${i}.bin`, open: async () => source() }));
    const reader = zipStream(entries, 0).getReader();
    let read = 0;
    for (let i = 0; i < 10; i++) {
      const r = await reader.read();
      if (r.done) break;
      read++;
      await new Promise((ok) => setTimeout(ok, 0));
      // Nothing is read ahead of the reader by more than a piece.
      expect(pulled).toBeLessThanOrEqual(read + 1);
    }
    await reader.cancel();
  });

  it("refuse a folder out of reach, and one past the bound", async () => {
    const w = world();
    const mine = await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "Mine" });
    await expect(zipUrl(w.drive, person(BOB), mine.id)).rejects.toMatchObject({ code: "not_found" });
    expect((await zipUrl(w.drive, person(ADA), mine.id)).files).toBe(0);
    const big = await writeFile(w.drive, person(ADA), { folderId: mine.id, name: "big.bin", bytes: text("x") });
    w.raw.prepare("UPDATE file SET bytes = ? WHERE id = ?").run(3 * 1024 ** 3, big.id);
    await expect(zipUrl(w.drive, person(ADA), mine.id)).rejects.toMatchObject({ code: "too_large" });
  });
});

describe("account-bound ZIP parts", () => {
  const caller = (userId: string) => ({ userId, role: "member" as const, orgId: ORG, personal: false });
  it("partitions large selections without flattening, repeating or losing empty folders", async () => {
    const w = world(), d = w.drive, p = person(ADA);
    const folder = await createFolder(d, p, { parentId: null, name: "Summer" });
    const empty = await createFolder(d, p, { parentId: folder.id, name: "Empty" });
    const nested = await createFolder(d, p, { parentId: folder.id, name: "Nested" });
    for (let i = 0; i < 80; i++) await createFolder(d, p, { parentId: folder.id, name: "Row " + i });
    const file = await writeFile(d, p, { folderId: nested.id, name: "CON.txt", bytes: text("One") });
    await writeFile(d, p, { folderId: nested.id, name: "con.txt", bytes: text("Two") });
    const plan = await command(d,p,{op:"archivePlan",ids:[file.id,empty.id,nested.id,folder.id],mib:128}) as ArchivePlan;
    expect(plan).toMatchObject({files:2,folders:83,bytes:6,skipped:0});
    expect(plan.parts).toHaveLength(2);
    const result = new Map<string,string>();
    for (const part of plan.parts) {
      const r = await w.service.archive(caller(ADA), {plan:plan.id,part:part.number});
      if (!r.ok) throw new Error(r.code);
      const archive = unzip(new Uint8Array(await r.value.arrayBuffer()));
      expect(JSON.parse(archive.get("Files manifest " + part.number + ".json")!).omitted).toBe(0);
      for (const [name,bytes] of archive) {
        expect(result.has(name)).toBe(false);
        result.set(name,bytes);
      }
    }
    expect(result.get("Summer/Empty/")).toBe("");
    expect(result.get("Summer/Nested/_CON.txt")).toBe("One");
    expect(result.get("Summer/Nested/_con (2).txt")).toBe("Two");
  });
  it("rechecks each entry, redacts unavailable names, and enforces account and expiry", async () => {
    const w=world(),d=w.drive,p=person(ADA);
    const folder=await createFolder(d,p,{space:{kind:"private",userId:ADA},name:"Folder",parentId:null});
    const f=await writeFile(d,p,{folderId:folder.id,name:"Confidential.txt",bytes:text("private")});
    const grant=await share(d,p,folder.id,{grantee:{kind:"person",userId:BOB},role:"viewer"});
    const plan=await command(d,person(BOB),{op:"archivePlan",ids:[folder.id],mib:512}) as ArchivePlan;
    const ref={plan:plan.id,part:1};
    expect(await w.service.archive(caller(ADA),ref)).toMatchObject({ok:false,code:"not_found"});
    const started=await w.service.archive(caller(BOB),ref);
    if(!started.ok)throw new Error(started.code);
    await unshare(d,p,grant.shareId);
    const result=unzip(new Uint8Array(await started.value.arrayBuffer()));
    expect([...result.keys()]).toEqual(["Files manifest 1.json"]);
    expect(result.get("Files manifest 1.json")).not.toContain(f.name);
    expect(JSON.parse(result.get("Files manifest 1.json")!).omitted).toBe(2);
    w.clock.t+=3600000;
    expect(await w.service.archive(caller(BOB),ref)).toMatchObject({ok:false,code:"not_found"});
  });
  it("splits by byte budget, offers oversized files directly and never substitutes a newer version",async()=>{
    const w=world(),d=w.drive,p=person(ADA);
    const files=await Promise.all(["A","B","C"].map(name=>writeFile(d,p,{name:name+".txt",bytes:text(name)})));
    for(const [i,f] of files.entries())w.raw.prepare("UPDATE file SET bytes=? WHERE id=?").run((i===2?150:75)*1024**2,f.id);
    const plan=await command(d,p,{op:"archivePlan",ids:files.map(f=>f.id),mib:128}) as ArchivePlan;
    expect(plan.parts).toHaveLength(2);
    expect(plan.entries[2]?.individual?.version).toBe(files[2]!.versionId);
    await writeFile(d,p,{replaceFileId:files[0]!.id,name:"A.txt",bytes:text("New")});
    const result=await w.service.archive(caller(ADA),{plan:plan.id,part:1});
    if(!result.ok)throw new Error(result.code);
    const zip=unzip(new Uint8Array(await result.value.arrayBuffer()));
    expect([...zip.keys()]).toEqual(["Files manifest 1.json"]);
    expect(JSON.parse(zip.get("Files manifest 1.json")!).omitted).toBe(1);
  });
});
