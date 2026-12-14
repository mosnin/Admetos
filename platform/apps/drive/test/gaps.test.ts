import { describe, expect, it } from "vitest";
import { DRIVE_EDIT_LINK_UPLOADS, DRIVE_MAX_EDIT_LINK_DAYS, DRIVE_MAX_VERSIONS, mayReceiveEvent } from "@admetos/contracts";
import {
  applyAccountsEvent,
  applyBulkPlan,
  planBulk,
  completeRequestUpload,
  createFolder,
  editLink,
  getFile,
  listActivity,
  memoryAddStmts,
  memoryChangeStmts,
  memoryFiles,
  memoryFileText,
  purge,
  readContent,
  readLink,
  rememberFolder,
  renameFile,
  restore,
  requestPutPart,
  setEditLinks,
  share,
  startEditUpload,
  sweep,
  syncFolder,
  syncMemory,
  trash,
  unshare,
  usage,
  writeFile,
  type Drive,
} from "../src/drive.js";
import { DRIVE_READ_SCOPE } from "@admetos/contracts";
import { ADA, agent, appP, BOB, CAROL, http, ORG, OTHER_ORG, person, text, world } from "./harness.js";

const DAY = 86_400_000;
const tok = (s: { linkUrl?: string }) => s.linkUrl!.split("/l/")[1]!;
const body = async (r: { object: { body: ReadableStream<Uint8Array> } }) => new TextDecoder().decode(await new Response(r.object.body).arrayBuffer());

async function edit(d: Drive, token: string, s: string) {
  const bytes = text(s);
  const t = await startEditUpload(d, token, { bytes: bytes.length });
  await requestPutPart(d, token, t.uploadId, t.token, 1, bytes);
  return completeRequestUpload(d, token, t.uploadId, t.token);
}

describe("activity (decision 23)", () => {
  it("reads a file's own rows to whoever may read it, newest first, a page at a time", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("a") });
    for (let i = 0; i < 3; i++) {
      w.clock.t += 1000;
      await renameFile(w.drive, person(ADA), f.id, `a${i}.txt`);
    }
    const page = await listActivity(w.drive, person(BOB), { target: { kind: "file", id: f.id }, limit: 2 });
    expect(page.items.map((i) => i.action)).toEqual(["file.renamed", "file.renamed"]);
    expect(page.items[0]).toMatchObject({ actor: { type: "user", id: ADA }, target: f.id, targetName: "a2.txt" });
    const next = await listActivity(w.drive, person(BOB), { target: { kind: "file", id: f.id }, cursor: page.cursor!, limit: 2 });
    expect(next.items.length).toBe(2);
    expect(next.items.at(-1)!.at <= page.items.at(-1)!.at).toBe(true);
    await expect(listActivity(w.drive, person(BOB), { cursor: "junk" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("gives the workspace's feed only to a token that may read Drive, whatever its role", async () => {
    const w = world();
    await writeFile(w.drive, person(ADA), { name: "plan.txt", bytes: text("p") });
    const h = await http(w);
    const bare = await h.req("/v1/activity", { headers: { authorization: `Bearer ${await h.personToken(ADA, "owner", ORG, "openid")}` } });
    expect(bare.status).toBe(403);
    expect(JSON.stringify(await bare.json())).not.toContain("plan.txt");
    const read = await h.req("/v1/activity", { headers: { authorization: `Bearer ${await h.personToken(ADA, "owner", ORG, `openid ${DRIVE_READ_SCOPE}`)}` } });
    expect(read.status).toBe(200);
    expect(((await read.json()) as { items: { targetName: string | null }[] }).items.map((i) => i.targetName)).toContain("plan.txt");
    await expect(listActivity(w.drive, { kind: "person", orgId: ORG, userId: ADA, role: "owner", personal: false, scopes: [] }, {})).rejects.toMatchObject({ code: "forbidden" });
  });

  it("reads a record shared from another workspace from the workspace that keeps it, and nothing else of that workspace", async () => {
    const w = world();
    const f = await writeFile(w.drive, person(ADA, "admin"), { name: "spec.txt", bytes: text("spec") });
    const other = await writeFile(w.drive, person(ADA, "admin"), { name: "other.txt", bytes: text("o") });
    await renameFile(w.drive, person(ADA, "admin"), f.id, "spec2.txt");
    await renameFile(w.drive, person(ADA, "admin"), other.id, "other2.txt");
    const s = await share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "workspace", orgId: OTHER_ORG }, role: "viewer" });
    const guest = person(CAROL, "admin", OTHER_ORG, { consent: s.shareId });
    const page = await listActivity(w.drive, guest, { target: { kind: "file", id: f.id } });
    expect(page.items.map((i) => i.action)).toContain("file.renamed");
    expect(new Set(page.items.map((i) => i.target))).toEqual(new Set([f.id]));
    // Their own workspace's feed is theirs alone: the sharing workspace's rows are not in it.
    const own = await listActivity(w.drive, person(CAROL, "admin", OTHER_ORG), {});
    expect(own.items.some((i) => i.target === f.id || i.target === other.id)).toBe(false);
    await expect(listActivity(w.drive, guest, { target: { kind: "file", id: other.id } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("answers not found for a file the reader cannot see", async () => {
    const w = world();
    const mine = await createFolder(w.drive, person(ADA), { parentId: null, name: "Mine", space: { kind: "private", userId: ADA } });
    const f = await writeFile(w.drive, person(ADA), { name: "secret.txt", bytes: text("s"), folderId: mine.id, space: { kind: "private", userId: ADA } });
    await expect(listActivity(w.drive, person(BOB), { target: { kind: "file", id: f.id } })).rejects.toMatchObject({ code: "not_found" });
    await expect(listActivity(w.drive, person(BOB), { target: { kind: "folder", id: mine.id } })).rejects.toMatchObject({ code: "not_found" });
  });

  it("reads a folder with what is directly in it", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Docs" });
    const f = await writeFile(w.drive, person(ADA), { name: "in.txt", bytes: text("x"), folderId: dir.id });
    await writeFile(w.drive, person(ADA), { name: "out.txt", bytes: text("y") });
    const page = await listActivity(w.drive, person(BOB), { target: { kind: "folder", id: dir.id } });
    expect(new Set(page.items.map((i) => i.target))).toEqual(new Set([dir.id, f.id]));
  });

  it("reads a folder holding more than D1 binds at once", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Many" });
    for (let i = 0; i < 110; i++) await createFolder(w.drive, person(ADA), { parentId: dir.id, name: `f${i}` });
    const page = await listActivity(w.drive, person(BOB), { target: { kind: "folder", id: dir.id } });
    expect(page.items).toHaveLength(50);
    expect(page.cursor).not.toBeNull();
  });

  it("hides a record that is gone unless its deletion says it was the workspace's, failing closed", async () => {
    const w = world();
    const pub = await writeFile(w.drive, person(ADA), { name: "pub.txt", bytes: text("p") });
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Old" });
    await trash(w.drive, person(ADA), pub.id);
    await purge(w.drive, person(ADA), pub.id);
    await trash(w.drive, person(ADA), dir.id);
    w.clock.t += 31 * DAY;
    await sweep(w.drive);
    // The sweep records each folder it deletes, with its space.
    expect(w.raw.prepare("SELECT json_extract(detail, '$.space') AS space FROM audit_log WHERE action = 'folder.deleted' AND target = ?").get(dir.id)).toEqual({ space: "workspace" });
    // A file and a folder deleted before deletions recorded a space say nothing about whose they were: hidden.
    const old = (id: string, action: string, detail: string) =>
      w.raw.prepare("INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail) VALUES (?, ?, ?, 'user', ?, ?, ?, ?)").run(`aud_${action.replace(".", "")}${id.slice(4)}`, 1, ORG, BOB, action, id, detail);
    old("fil_oldoldoldold1", "file.created", "{}");
    old("fil_oldoldoldold1", "file.deleted", '{"reason":"trash_expired"}');
    old("fld_oldoldoldold1", "folder.created", "{}");
    // What is about the workspace itself is shown.
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const targets = (await listActivity(w.drive, person(ADA, "owner"), {})).items.map((i) => i.target);
    expect(targets).toContain(pub.id);
    expect(targets).toContain(dir.id);
    expect(targets).toContain(ORG);
    expect(targets).not.toContain("fil_oldoldoldold1");
    expect(targets).not.toContain("fld_oldoldoldold1");
  });

  it("shows the workspace to owners and admins only, without another member's private space, even after a purge", async () => {
    const w = world();
    const pub = await writeFile(w.drive, person(ADA), { name: "pub.txt", bytes: text("p") });
    const priv = await writeFile(w.drive, person(BOB), { name: "bob.txt", bytes: text("b"), space: { kind: "private", userId: BOB } });
    await trash(w.drive, person(BOB), priv.id);
    await purge(w.drive, person(BOB), priv.id);
    await expect(listActivity(w.drive, person(CAROL), {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(listActivity(w.drive, agent(), {})).rejects.toMatchObject({ code: "forbidden" });
    const all = await listActivity(w.drive, person(ADA, "owner"), {});
    const targets = all.items.map((i) => i.target);
    expect(targets).toContain(pub.id);
    expect(targets).not.toContain(priv.id);
    // Bob reads his own.
    expect((await listActivity(w.drive, person(BOB, "admin"), {})).items.map((i) => i.target)).toContain(priv.id);
  });
});

describe("purging an empty trashed folder", () => {
  it("leaves it alone when a restore lands between the sweep's read and its delete", async () => {
    const w = world();
    const owner = person(ADA, "owner");
    const kept = await createFolder(w.drive, owner, { parentId: null, name: "Kept" });
    const gone = await createFolder(w.drive, owner, { parentId: null, name: "Gone" });
    await trash(w.drive, owner, kept.id);
    await trash(w.drive, owner, gone.id);
    w.clock.t += 31 * DAY;
    // The restore lands just before the sweep's purge batch runs, after the sweep chose both folders.
    const batch = w.drive.db.batch.bind(w.drive.db);
    let raced = false;
    w.drive.db.batch = (async (stmts: Parameters<typeof batch>[0]) => {
      // The folder purge is the sweep's one batch of two statements a folder: an audit row and its delete.
      if (!raced && stmts.length === 4 && stmts.every((x) => /folder|audit_log/.test(String((x as unknown as { sql?: string }).sql ?? "folder")))) {
        raced = true;
        await restore(w.drive, owner, kept.id);
      }
      return batch(stmts);
    }) as typeof w.drive.db.batch;
    await sweep(w.drive);
    expect(raced).toBe(true);
    expect(w.raw.prepare("SELECT trashed_at FROM folder WHERE id = ?").get(kept.id)).toEqual({ trashed_at: null });
    expect(w.raw.prepare("SELECT 1 AS x FROM folder WHERE id = ?").get(gone.id)).toBeUndefined();
    const deleted = w.audit().filter((a) => a.action === "folder.deleted").map((a) => a.target);
    expect(deleted).toEqual([gone.id]);
  });
});

describe("edit links (decision 24)", () => {
  async function linked() {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("one") });
    const exp = new Date(w.clock.t + 3 * DAY).toISOString();
    return { w, f, exp };
  }

  it("are ended inside the trash itself, so a restore that lands right after it brings none back", async () => {
    const { w, exp } = await linked();
    const owner = person(ADA, "owner");
    await setEditLinks(w.drive, owner, true);
    const box = await createFolder(w.drive, owner, { parentId: null, name: "Box" });
    const single = await writeFile(w.drive, person(ADA), { name: "single.txt", bytes: text("1") });
    const inner = await writeFile(w.drive, person(ADA), { folderId: box.id, name: "inner.txt", bytes: text("2") });
    const bulk = await writeFile(w.drive, person(ADA), { name: "bulk.txt", bytes: text("3") });
    const tokens = new Map<string, string>();
    for (const f of [single, inner, bulk]) tokens.set(f.id, tok(await share(w.drive, owner, f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })));
    // Each trash's own batch is followed at once by a restore, before anything the trash does after it commits.
    const batch = w.drive.db.batch.bind(w.drive.db);
    let restoreNext: string | null = null;
    w.drive.db.batch = (async (stmts: Parameters<typeof batch>[0]) => {
      const out = await batch(stmts);
      const id = restoreNext;
      if (id && stmts.some((x) => /trashed_at = \?/.test(String((x as unknown as { sql: string }).sql)))) {
        restoreNext = null;
        await restore(w.drive, owner, id);
      }
      return out;
    }) as typeof w.drive.db.batch;
    restoreNext = single.id;
    await trash(w.drive, owner, single.id);
    restoreNext = box.id;
    await trash(w.drive, owner, box.id);
    const plan = await planBulk(w.drive, owner, { op: "trash", files: [bulk.id] });
    restoreNext = bulk.id;
    await applyBulkPlan(w.drive, owner, { plan: plan.plan, digest: plan.digest, count: 1 });
    expect(restoreNext).toBeNull();
    for (const f of [single, inner, bulk]) {
      expect(w.raw.prepare("SELECT trashed_at FROM file WHERE id = ?").get(f.id)).toEqual({ trashed_at: null });
      await expect(editLink(w.drive, tokens.get(f.id)!)).rejects.toMatchObject({ code: "not_found" });
    }
    expect((w.raw.prepare("SELECT count(*) AS n FROM share WHERE grantee_kind = 'link' AND role = 'editor'").get() as { n: number }).n).toBe(0);
    expect(w.audit().filter((x) => x.action === "file.unshared").map((x) => x.target).sort()).toEqual([single.id, inner.id, bulk.id].sort());
  });

  it("are never made once turned off, even when they are turned off between the share's check and its write", async () => {
    const { w, f, exp } = await linked();
    const owner = person(ADA, "owner");
    await setEditLinks(w.drive, owner, true);
    const before = await share(w.drive, owner, f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    // Edit links go off after `share` has read them as on, just before its insert runs.
    const batch = w.drive.db.batch.bind(w.drive.db);
    let raced = false;
    w.drive.db.batch = (async (stmts: Parameters<typeof batch>[0]) => {
      if (!raced && /INSERT INTO share/.test(String((stmts[0] as unknown as { sql: string }).sql))) {
        raced = true;
        await setEditLinks(w.drive, owner, false);
      }
      return batch(stmts);
    }) as typeof w.drive.db.batch;
    await expect(share(w.drive, owner, f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })).rejects.toMatchObject({ code: "forbidden" });
    expect(raced).toBe(true);
    const editors = () => w.raw.prepare("SELECT count(*) AS n FROM share WHERE grantee_kind = 'link' AND role = 'editor'").get() as { n: number };
    expect(editors().n).toBe(0);
    // Nothing comes back when they are turned on again: the earlier link was ended with the switch, the raced one never written.
    await setEditLinks(w.drive, owner, true);
    expect(editors().n).toBe(0);
    await expect(editLink(w.drive, tok(before))).rejects.toMatchObject({ code: "not_found" });
    const audit = w.audit();
    expect(audit.filter((x) => x.action === "file.unshared").map((x) => x.target)).toEqual([f.id]);
    expect(audit.filter((x) => x.action === "file.shared").length).toBe(1);
    // A view link still works the same way while edit links are off.
    expect((await share(w.drive, owner, f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: exp })).linkUrl).toMatch(/\/l\/dlk_/);
  });

  it("are all ended by a trash, past the first hundred, on a file and under a folder, and stay ended after a restore", async () => {
    const { w, f, exp } = await linked();
    const owner = person(ADA, "owner");
    await setEditLinks(w.drive, owner, true);
    const box = await createFolder(w.drive, owner, { parentId: null, name: "Box" });
    const g = await writeFile(w.drive, person(ADA), { folderId: box.id, name: "inner.txt", bytes: text("two") });
    const links = { [f.id]: [] as string[], [g.id]: [] as string[] };
    for (const id of [f.id, g.id]) for (let i = 0; i < 105; i++) links[id]!.push(tok(await share(w.drive, owner, id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })));
    const live = (id: string) => (w.raw.prepare("SELECT count(*) AS n FROM share WHERE target_id = ? AND grantee_kind = 'link' AND role = 'editor'").get(id) as { n: number }).n;
    expect(live(f.id)).toBe(105);
    await trash(w.drive, owner, f.id);
    await trash(w.drive, owner, box.id);
    // Gone before either trash returned, every one of them.
    expect(live(f.id)).toBe(0);
    expect(live(g.id)).toBe(0);
    await restore(w.drive, owner, f.id);
    await restore(w.drive, owner, box.id);
    expect(live(f.id) + live(g.id)).toBe(0);
    for (const t of [links[f.id]!.at(-1)!, links[g.id]!.at(-1)!, links[f.id]![0]!]) await expect(editLink(w.drive, t)).rejects.toMatchObject({ code: "not_found" });
  });

  it("are off until an owner or admin turns them on, and only a manager of the file makes one, for 7 days at most", async () => {
    const { w, f, exp } = await linked();
    await expect(share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })).rejects.toMatchObject({ code: "forbidden" });
    await expect(setEditLinks(w.drive, person(BOB), true)).rejects.toMatchObject({ code: "forbidden" });
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    expect((await usage(w.drive, person(ADA))).editLinks).toBe(true);
    // A member edits a workspace file but does not manage it.
    await expect(share(w.drive, person(BOB), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })).rejects.toMatchObject({ code: "forbidden" });
    await expect(share(w.drive, agent(), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp })).rejects.toMatchObject({ code: "forbidden" });
    const late = new Date(w.clock.t + (DRIVE_MAX_EDIT_LINK_DAYS + 1) * DAY).toISOString();
    await expect(share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: late })).rejects.toMatchObject({ code: "invalid" });
    await expect(share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "link" }, role: "editor" })).rejects.toMatchObject({ code: "invalid" });
    const s = await share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    expect(s.linkUrl).toMatch(/\/l\/dle_/);
    // The count is what turning them off ends: live edit links only, gone once they are off.
    await share(w.drive, person(ADA, "admin"), f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: exp });
    expect((await usage(w.drive, person(ADA))).editLinkCount).toBe(1);
    await setEditLinks(w.drive, person(ADA, "owner"), false);
    expect((await usage(w.drive, person(ADA))).editLinkCount).toBe(0);
  });

  it("let the holder read the file and add a version, and nothing else", async () => {
    const { w, f, exp } = await linked();
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const s = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    const token = tok(s);
    expect(await editLink(w.drive, token)).toMatchObject({ name: "notes.txt", bytes: 3 });
    expect(await body(await readLink(w.drive, token))).toBe("one");
    await edit(w.drive, token, "two!");
    const g = await getFile(w.drive, person(ADA), f.id);
    expect(g.file).toMatchObject({ version: 2, bytes: 4, name: "notes.txt" });
    expect(await body(await readContent(w.drive, person(ADA), f.id))).toBe("two!");
    expect(w.audit().some((a) => a.actor_type === "link" && a.target === f.id)).toBe(true);
    // A view token is not an edit token.
    const view = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: exp });
    await expect(startEditUpload(w.drive, tok(view), { bytes: 1 })).rejects.toMatchObject({ code: "not_found" });
  });

  it("end when revoked, when edit links are turned off, when they expire, when the file is trashed, and when the maker leaves", async () => {
    const { w, f, exp } = await linked();
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const mk = async () => share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    const a = await mk();
    await unshare(w.drive, person(ADA, "owner"), a.shareId);
    await expect(editLink(w.drive, tok(a))).rejects.toMatchObject({ code: "not_found" });
    const b = await mk();
    await setEditLinks(w.drive, person(ADA, "owner"), false);
    await expect(editLink(w.drive, tok(b))).rejects.toMatchObject({ code: "not_found" });
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const c = await mk();
    w.clock.t += 4 * DAY;
    await expect(editLink(w.drive, tok(c))).rejects.toMatchObject({ code: "not_found" });
    const exp2 = new Date(w.clock.t + DAY).toISOString();
    const e = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp2 });
    expect(await applyAccountsEvent(w.drive, { id: "evt_1", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_ada00001", userId: ADA, role: "owner", reason: "removed", by: BOB } })).toBe(true);
    await expect(editLink(w.drive, tok(e))).rejects.toMatchObject({ code: "not_found" });
    const t = await share(w.drive, person(BOB, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp2 });
    await trash(w.drive, person(BOB, "owner"), f.id);
    await expect(editLink(w.drive, tok(t))).rejects.toMatchObject({ code: "not_found" });
  });

  it("end for good when the file is trashed, aborting their uploads, so a restore brings none back", async () => {
    const { w, f, exp } = await linked();
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const s = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    const open = await startEditUpload(w.drive, tok(s), { bytes: 2 });
    await trash(w.drive, person(ADA, "owner"), f.id);
    expect(w.raw.prepare("SELECT count(*) AS n FROM share WHERE id = ?").get(s.shareId)).toEqual({ n: 0 });
    expect(w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(open.uploadId)).toEqual({ status: "aborted" });
    expect(w.raw.prepare("SELECT json_extract(detail, '$.reason') AS reason FROM audit_log WHERE action = 'file.unshared' AND target = ?").all(f.id)).toEqual([{ reason: "trashed" }]);
    await restore(w.drive, person(ADA, "owner"), f.id);
    await expect(editLink(w.drive, tok(s))).rejects.toMatchObject({ code: "not_found" });
  });

  it("take at most 50 uploads each, and never push a member's version out of the history", async () => {
    const { w, f, exp } = await linked();
    await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("two"), replaceFileId: f.id });
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const a = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    for (let i = 0; i < DRIVE_EDIT_LINK_UPLOADS; i++) await edit(w.drive, tok(a), `v${i}`);
    await expect(startEditUpload(w.drive, tok(a), { bytes: 1 })).rejects.toMatchObject({ code: "link_exhausted" });
    const b = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    await edit(w.drive, tok(b), "last");
    const rows = w.raw.prepare("SELECT created_by_type AS t, count(*) AS n FROM file_version WHERE file_id = ? GROUP BY created_by_type ORDER BY t").all(f.id);
    // The member's two versions stay; the links' are pruned among themselves to the newest 50.
    expect(rows).toEqual([
      { t: "link", n: DRIVE_MAX_VERSIONS },
      { t: "user", n: 2 },
    ]);
    expect(await body(await readContent(w.drive, person(ADA), f.id))).toBe("last");
  });

  it("never let a member's next upload prune member history to make room for link versions", async () => {
    const { w, f, exp } = await linked();
    for (let i = 0; i < 9; i++) await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text(`m${i}`), replaceFileId: f.id });
    await setEditLinks(w.drive, person(ADA, "owner"), true);
    const a = await share(w.drive, person(ADA, "owner"), f.id, { grantee: { kind: "link" }, role: "editor", expiresAt: exp });
    for (let i = 0; i < DRIVE_EDIT_LINK_UPLOADS; i++) await edit(w.drive, tok(a), `v${i}`);
    await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("member again"), replaceFileId: f.id });
    const rows = w.raw.prepare("SELECT created_by_type AS t, count(*) AS n FROM file_version WHERE file_id = ? GROUP BY created_by_type ORDER BY t").all(f.id);
    expect(rows).toEqual([
      { t: "link", n: DRIVE_EDIT_LINK_UPLOADS },
      { t: "user", n: 11 },
    ]);
  });
});

describe("memory (decision 26)", () => {
  it("tells Stored about text files under a remembered folder, as ids, and lets only Stored read them", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const sub = await createFolder(w.drive, person(ADA), { parentId: dir.id, name: "Deep" });
    const a = await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("# alpha"), folderId: dir.id });
    const b = await writeFile(w.drive, person(ADA), { name: "b.txt", bytes: text("beta"), folderId: sub.id });
    await writeFile(w.drive, person(ADA), { name: "c.bin", bytes: new Uint8Array([0, 1, 2, 255]), folderId: dir.id, mediaType: "application/octet-stream" });
    await expect(rememberFolder(w.drive, agent(), dir.id, true)).rejects.toMatchObject({ code: "forbidden" });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    const types = () => w.outbox().filter((e) => e.type.startsWith("com.admetos.drive.memory.")).map((e) => e.type.replace("com.admetos.drive.memory.", ""));
    expect(types()).toEqual(expect.arrayContaining(["folder_remembered", "file_added", "file_added"]));
    expect(types().filter((t) => t === "file_added").length).toBe(2);
    const added = w.outbox().find((e) => e.type.endsWith("file_added"))!;
    expect(Object.keys(added.data).sort()).toEqual(["fileId", "folderId", "org", "versionId"]);
    const stored = appP("stored");
    const list = await memoryFiles(w.drive, stored);
    expect(new Set(list.items.map((i) => i.fileId))).toEqual(new Set([a.id, b.id]));
    expect((await memoryFileText(w.drive, stored, b.id, 1000)).text).toBe("beta");
    await expect(memoryFiles(w.drive, appP("operate"))).rejects.toMatchObject({ code: "not_found" });
    await expect(memoryFileText(w.drive, appP("operate"), b.id, 1000)).rejects.toMatchObject({ code: "not_found" });
    // A change, then a trash, then forgetting: each one event, and a second sweep says nothing new.
    await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("# alpha 2"), folderId: dir.id, replaceFileId: a.id });
    await trash(w.drive, person(ADA), b.id);
    await sweep(w.drive);
    expect(types().slice(-2)).toEqual(expect.arrayContaining(["file_changed", "file_removed"]));
    const before = w.outbox().length;
    expect(await syncMemory(w.drive, ORG)).toBe(0);
    expect(w.outbox().length).toBe(before);
    await rememberFolder(w.drive, person(BOB), dir.id, false);
    expect(types().slice(-2)).toEqual(["folder_forgotten", "file_removed"]);
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
  });

  it("asks again when Stored reads, by the sweep's own test", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const a = await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("alpha"), folderId: dir.id });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    const stored = appP("stored");
    expect((await memoryFileText(w.drive, stored, a.id, 100)).text).toBe("alpha");
    // Bob leaves: before any sweep, Stored can no longer read what he asked it to remember.
    expect(await applyAccountsEvent(w.drive, { id: "evt_bob", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA } })).toBe(true);
    await expect(memoryFileText(w.drive, stored, a.id, 100)).rejects.toMatchObject({ code: "not_found" });
    await syncMemory(w.drive, ORG);
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
    // Nor what sits in another member's private space, whoever marked it.
    const mine = await createFolder(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, parentId: null, name: "Mine" });
    const p = await writeFile(w.drive, person(ADA), { space: { kind: "private", userId: ADA }, folderId: mine.id, name: "p.md", bytes: text("private") });
    w.raw.prepare("UPDATE folder SET remember_by = ?, remember_at = 1, remember_role = 'admin' WHERE id = ?").run(CAROL, mine.id);
    w.raw.prepare("INSERT INTO memory_file (file_id, org_id, folder_id, version_id, at) VALUES (?, ?, ?, ?, 1)").run(p.id, ORG, mine.id, p.versionId);
    await expect(memoryFileText(w.drive, stored, p.id, 100)).rejects.toMatchObject({ code: "not_found" });
  });

  it("hides a file from Stored the moment a folder between it and the remembered folder is in the trash", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const sub = await createFolder(w.drive, person(ADA), { parentId: dir.id, name: "Old" });
    const a = await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("alpha"), folderId: sub.id });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    const stored = appP("stored");
    expect((await memoryFileText(w.drive, stored, a.id, 100)).text).toBe("alpha");
    // Only the folder in between goes to the trash; the file row itself is untouched.
    w.raw.prepare("UPDATE folder SET trashed_at = 1 WHERE id = ?").run(sub.id);
    await expect(memoryFileText(w.drive, stored, a.id, 100)).rejects.toMatchObject({ code: "not_found" });
    await syncMemory(w.drive, ORG);
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
  });

  it("reads every remembered folder across runs, however many, and is synced only once the round wraps", async () => {
    const w = world();
    const files: string[] = [];
    for (let i = 0; i < 55; i++) {
      const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: `w${String(i).padStart(2, "0")}` });
      files.push((await writeFile(w.drive, person(ADA), { name: `${i}.md`, bytes: text(`n${i}`), folderId: dir.id })).id);
      w.raw.prepare("UPDATE folder SET remember_by = ?, remember_at = 1, remember_role = 'member' WHERE id = ?").run(BOB, dir.id);
    }
    const stored = appP("stored");
    const all = async () => {
      const out: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await memoryFiles(w.drive, stored, cursor);
        out.push(...page.items.map((i) => i.fileId));
        cursor = page.cursor ?? undefined;
      } while (cursor);
      return out.sort();
    };
    const synced = () => w.raw.prepare("SELECT memory_synced_at IS NOT NULL AS synced, memory_cursor IS NOT NULL AS mid FROM org_usage WHERE org_id = ?").get(ORG);
    await syncMemory(w.drive, ORG);
    expect(await all()).toHaveLength(50);
    expect(synced()).toEqual({ synced: 0, mid: 1 });
    await syncMemory(w.drive, ORG);
    expect(await all()).toEqual([...files].sort());
    expect(synced()).toEqual({ synced: 1, mid: 0 });
    // A file under a folder past the 50th goes: the first page leaves it alone, the page that reads its folder removes it.
    const late = w.raw.prepare("SELECT f.id AS id FROM file f JOIN folder d ON d.id = f.folder_id WHERE d.remember_by IS NOT NULL ORDER BY d.id LIMIT 1 OFFSET 52").get() as { id: string };
    await trash(w.drive, person(ADA), late.id);
    await syncMemory(w.drive, ORG);
    expect(await all()).toContain(late.id);
    await syncMemory(w.drive, ORG);
    expect(await all()).not.toContain(late.id);
    expect(await all()).toHaveLength(54);
  });

  it("reads a level of more than 100 folders, and finds a file however many folders sit beside it", async () => {
    const w = world();
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    for (let i = 0; i < 105; i++) await createFolder(w.drive, person(ADA), { parentId: dir.id, name: `s${i}` });
    const f = await writeFile(w.drive, person(ADA), { name: "deep.md", bytes: text("deep"), folderId: dir.id });
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    expect((await memoryFiles(w.drive, appP("stored"))).items.map((i) => i.fileId)).toEqual([f.id]);
    await syncMemory(w.drive, ORG);
    expect(w.raw.prepare("SELECT memory_synced_at IS NOT NULL AS synced FROM org_usage WHERE org_id = ?").get(ORG)).toEqual({ synced: 1 });
    // Past the bound: the file now sits in a folder the walk cannot reach.
    const fill = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001)
      INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at)
      SELECT printf('fld_0%015d', i), org_id, space_kind, space_ref, id, printf('n%d', i), created_by_type, created_by, created_at FROM n, folder WHERE folder.id = ?`;
    w.raw.prepare(fill).run(dir.id);
    w.raw.prepare("INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, created_by_type, created_by, created_at) SELECT 'fld_zzzzzzzzzzzzzzzz', org_id, space_kind, space_ref, id, 'last', created_by_type, created_by, created_at FROM folder WHERE id = ?").run(dir.id);
    w.raw.prepare("UPDATE file SET folder_id = 'fld_zzzzzzzzzzzzzzzz' WHERE id = ?").run(f.id);
    const before = w.outbox().length;
    await syncMemory(w.drive, ORG);
    expect(w.outbox().slice(before).filter((e) => e.type.endsWith("file_removed"))).toEqual([]);
    expect((await memoryFiles(w.drive, appP("stored"))).items.map((i) => i.fileId)).toEqual([f.id]);
  });

  it("reads a tree bigger than one run across runs, and tells Stored a file is gone only after a whole pass", async () => {
    const w = world();
    const stored = appP("stored");
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const first = await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("alpha"), folderId: dir.id });
    // Two more clean text files at one level than a run reads, so the tree is still over the bound with one gone.
    w.raw
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1001)
         INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, created_by_type, created_by, created_at, updated_at)
         SELECT printf('fil_x%015d', i), org_id, space_kind, space_ref, folder_id, printf('n%d.md', i), version, printf('ver_x%015d', i), media_type, bytes, sha256, scan, created_by_type, created_by, created_at, updated_at FROM n, file WHERE file.id = ?`,
      )
      .run(first.id);
    const all = async () => {
      const out: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await memoryFiles(w.drive, stored, cursor);
        out.push(...page.items.map((i) => i.fileId));
        cursor = page.cursor ?? undefined;
      } while (cursor);
      return out;
    };
    const events = (type: string) => w.outbox().filter((e) => e.type === `com.admetos.drive.memory.${type}`).map((e) => e.data.fileId as string);
    // Remembering reads the first stretch; the sweep reads on from there, and every file is told once.
    await rememberFolder(w.drive, person(BOB), dir.id, true);
    expect(await all()).toHaveLength(1000);
    await syncMemory(w.drive, ORG);
    expect(await all()).toHaveLength(1002);
    expect(new Set(events("file_added")).size).toBe(1002);
    expect(events("file_added")).toHaveLength(1002);
    // A file the first stretch of the next pass reads past is gone: nothing is said until that pass ends.
    const early = w.raw.prepare("SELECT id FROM file WHERE folder_id = ? ORDER BY id LIMIT 1").get(dir.id) as { id: string };
    w.raw.prepare("UPDATE file SET trashed_at = 1 WHERE id = ?").run(early.id);
    await syncMemory(w.drive, ORG);
    expect(events("file_removed")).toEqual([]);
    expect(await all()).toContain(early.id);
    await syncMemory(w.drive, ORG);
    expect(events("file_removed")).toEqual([early.id]);
    expect(await all()).toHaveLength(1001);
    // Another whole pass says nothing new.
    const at = w.outbox().length;
    await syncMemory(w.drive, ORG);
    await syncMemory(w.drive, ORG);
    expect(w.outbox().length).toBe(at);
  });

  it("gives a pass one owner, so a sync and a sweep of the same new folder at once never tell Stored a live file is gone", async () => {
    // Holds one database call of `d` until `then` has run to the end on the real database.
    const hooked = (d: Drive, at: number, then: () => Promise<unknown>) => {
      let n = 0;
      const gate = async () => {
        if (n++ === at) await then();
      };
      const stmt = (st: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(st, {
          get(t, k) {
            if (k === "bind") return (...a: unknown[]) => stmt(t.bind(...a));
            if (k === "first" || k === "all" || k === "run" || k === "raw") {
              return async (...a: unknown[]) => {
                await gate();
                return (t[k] as (...x: unknown[]) => unknown)(...a);
              };
            }
            const v = Reflect.get(t, k);
            return typeof v === "function" ? v.bind(t) : v;
          },
        });
      const db = {
        prepare: (sql: string) => stmt(d.db.prepare(sql)),
        batch: async (stmts: D1PreparedStatement[]) => {
          await gate();
          return d.db.batch(stmts);
        },
      } as unknown as D1Database;
      return { drive: { ...d, db } as Drive, reached: () => n > at };
    };
    for (const first of ["folder", "sweep"] as const) {
      for (let at = 0; ; at++) {
        const w = world();
        const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
        const files: string[] = [];
        for (const n of ["a", "b", "c"]) files.push((await writeFile(w.drive, person(ADA), { name: `${n}.md`, bytes: text(n), folderId: dir.id })).id);
        w.raw.prepare("UPDATE folder SET remember_by = ?, remember_at = 1, remember_role = 'member' WHERE id = ?").run(BOB, dir.id);
        const other = () => (first === "folder" ? syncMemory(w.drive, ORG) : syncFolder(w.drive, ORG, dir.id));
        const h = hooked(w.drive, at, other);
        if (first === "folder") await syncFolder(h.drive, ORG, dir.id);
        else await syncMemory(h.drive, ORG);
        if (!h.reached()) break;
        await syncMemory(w.drive, ORG);
        await syncMemory(w.drive, ORG);
        const events = (type: string) => w.outbox().filter((e) => e.type === `com.admetos.drive.memory.${type}`).map((e) => e.data.fileId as string);
        expect(events("file_removed"), `${first} held at call ${at}`).toEqual([]);
        expect(events("file_added").sort(), `${first} held at call ${at}`).toEqual([...files].sort());
        expect((await memoryFiles(w.drive, appP("stored"))).items.map((i) => i.fileId).sort()).toEqual([...files].sort());
      }
    }
  });

  it("tells Stored about a folder's files in the same request it is remembered or forgotten, and leaves the round where it was", async () => {
    const w = world();
    const stored = appP("stored");
    const ids = async () => (await memoryFiles(w.drive, stored)).items.map((i) => `${i.fileId}:${i.folderId}`).sort();
    // A round part way through: 51 marked folders, so the first run stops at a cursor.
    const early: string[] = [];
    for (let i = 0; i < 51; i++) {
      const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: `a${String(i).padStart(2, "0")}` });
      early.push((await writeFile(w.drive, person(ADA), { name: `${i}.md`, bytes: text(`n${i}`), folderId: dir.id })).id);
      w.raw.prepare("UPDATE folder SET remember_by = ?, remember_at = 1, remember_role = 'member' WHERE id = ?").run(BOB, dir.id);
    }
    await syncMemory(w.drive, ORG);
    const round = () => w.raw.prepare("SELECT memory_cursor AS cursor, memory_synced_at AS synced FROM org_usage WHERE org_id = ?").get(ORG);
    const before = round();
    expect(before).toMatchObject({ synced: null });
    expect((before as { cursor: string | null }).cursor).not.toBeNull();
    const outer = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const inner = await createFolder(w.drive, person(ADA), { parentId: outer.id, name: "Team" });
    const top = await writeFile(w.drive, person(ADA), { name: "top.md", bytes: text("top"), folderId: outer.id });
    const deep = await writeFile(w.drive, person(ADA), { name: "deep.md", bytes: text("deep"), folderId: inner.id });
    const was = await ids();
    await rememberFolder(w.drive, person(BOB), outer.id, true);
    expect(await ids()).toEqual([...was, `${top.id}:${outer.id}`, `${deep.id}:${outer.id}`].sort());
    expect(round()).toEqual(before);
    // Remembering the folder inside moves its file through the change path; the outer folder's own file stays.
    const at = w.outbox().length;
    await rememberFolder(w.drive, person(BOB), inner.id, true);
    expect(await ids()).toEqual([...was, `${top.id}:${outer.id}`, `${deep.id}:${inner.id}`].sort());
    expect(w.outbox().slice(at).map((e) => e.type.replace("com.admetos.drive.memory.", ""))).toEqual(["folder_remembered", "file_changed"]);
    // Forgetting takes only that folder's rows, in the same request.
    // Forgetting the inner folder hands its file back to the outer one in the same request.
    await rememberFolder(w.drive, person(BOB), inner.id, false);
    expect(await ids()).toEqual([...was, `${top.id}:${outer.id}`, `${deep.id}:${outer.id}`].sort());
    await rememberFolder(w.drive, person(BOB), outer.id, false);
    expect(await ids()).toEqual(was);
    expect(round()).toEqual(before);
  });

  it("never lets a stale write take back a claim or add under a folder no longer marked", async () => {
    const w = world();
    const stored = appP("stored");
    const outer = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const inner = await createFolder(w.drive, person(ADA), { parentId: outer.id, name: "Team" });
    const f = await writeFile(w.drive, person(ADA), { name: "deep.md", bytes: text("deep"), folderId: inner.id });
    await rememberFolder(w.drive, person(BOB), outer.id, true);
    await rememberFolder(w.drive, person(BOB), inner.id, true);
    const at = w.outbox().length;
    // A sweep that read the row while the outer folder held it now tries to move it back: nothing changes.
    await w.drive.db.batch(memoryChangeStmts(w.drive, ORG, { file_id: f.id, folder_id: outer.id, version_id: f.versionId }, { folderId: outer.id, versionId: f.versionId }));
    expect((await memoryFiles(w.drive, stored)).items).toEqual([{ fileId: f.id, folderId: inner.id, versionId: f.versionId }]);
    expect(w.outbox().length).toBe(at);
    // An add for a folder unmarked since it was read writes nothing and tells Stored nothing.
    await rememberFolder(w.drive, person(BOB), outer.id, false);
    await rememberFolder(w.drive, person(BOB), inner.id, false);
    const after = w.outbox().length;
    await w.drive.db.batch(memoryAddStmts(w.drive, ORG, f.id, { folderId: inner.id, versionId: f.versionId }));
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
    expect(w.outbox().length).toBe(after);
  });

  it("is delivered to Stored alone", () => {
    expect(mayReceiveEvent("stored", "com.admetos.drive.memory.file_added")).toBe(true);
    expect(mayReceiveEvent("operate", "com.admetos.drive.memory.file_added")).toBe(false);
    expect(mayReceiveEvent("operate", "com.admetos.drive.file.created")).toBe(true);
  });
});
