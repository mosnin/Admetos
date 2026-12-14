import { describe, expect, it } from "vitest";
import { DRIVE_MAX_EDIT_LINK_DAYS, mayReceiveEvent } from "@admetos/contracts";
import {
  applyAccountsEvent,
  completeRequestUpload,
  createFolder,
  editLink,
  getFile,
  listActivity,
  memoryFiles,
  memoryFileText,
  purge,
  readContent,
  readLink,
  rememberFolder,
  renameFile,
  requestPutPart,
  setEditLinks,
  share,
  startEditUpload,
  sweep,
  syncMemory,
  trash,
  unshare,
  usage,
  writeFile,
  type Drive,
} from "../src/drive.js";
import { ADA, agent, appP, BOB, CAROL, ORG, person, text, world } from "./harness.js";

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

describe("edit links (decision 24)", () => {
  async function linked() {
    const w = world();
    const f = await writeFile(w.drive, person(ADA), { name: "notes.txt", bytes: text("one") });
    const exp = new Date(w.clock.t + 3 * DAY).toISOString();
    return { w, f, exp };
  }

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

  it("is delivered to Stored alone", () => {
    expect(mayReceiveEvent("stored", "com.admetos.drive.memory.file_added")).toBe(true);
    expect(mayReceiveEvent("operate", "com.admetos.drive.memory.file_added")).toBe(false);
    expect(mayReceiveEvent("operate", "com.admetos.drive.file.created")).toBe(true);
  });
});
