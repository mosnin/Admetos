import { describe, expect, it } from "vitest";
import { DRIVE_EVENT_DATA, DRIVE_PART_BYTES, DRIVE_REQUEST } from "@admetos/contracts";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import {
  abortRequestUpload,
  applyAccountsEvent,
  completeRequestUpload,
  createFolder,
  fileRequest,
  getFile,
  listFolder,
  putPart,
  readContent,
  readLink,
  requestFiles,
  requestPutPart,
  requestUploadStatus,
  setQuota,
  share,
  startRequestUpload,
  sweep,
  trash,
  unshare,
  uploadStatus,
  writeFile,
  type Drive,
} from "../src/drive.js";
import { createApp } from "../src/app.js";
import { driveService } from "../src/service.js";
import { ADA, agent, BOB, CAROL, ORG, person, text, world, type World } from "./harness.js";

const DAY = 86_400_000;

/** A workspace folder with a file request on it, made by Ada. */
async function requested(w: World, input: Parameters<typeof requestFiles>[3] = {}) {
  const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "Receipts" });
  const r = await requestFiles(w.drive, person(ADA), folder.id, input);
  return { folder, ...r };
}

/** Send one small file through a request, the way the upload page does. */
async function send(d: Drive, token: string, name: string, s: string) {
  const bytes = text(s);
  const t = await startRequestUpload(d, token, { name, bytes: bytes.length });
  await requestPutPart(d, token, t.uploadId, t.token, 1, bytes);
  return { ticket: t, receipt: await completeRequestUpload(d, token, t.uploadId, t.token) };
}

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

describe("file requests", () => {
  it("lands what a holder sends in the folder, attributed to the request, with the usual events and audit", async () => {
    const w = world();
    const { folder, shareId, token, expiresAt } = await requested(w, { note: "Q4 receipts" });
    expect(token).toMatch(/^dfr_/);
    expect(Date.parse(expiresAt) - w.clock.t).toBe(DRIVE_REQUEST.defaultDays * DAY);
    // Only the digest is kept.
    const row = w.raw.prepare("SELECT * FROM share WHERE id = ?").get(shareId) as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ role: "upload", grantee_kind: "link", target_kind: "folder", note: "Q4 receipts", max_files: DRIVE_REQUEST.files.default, max_bytes: DRIVE_REQUEST.bytes.default });

    expect(await fileRequest(w.drive, token)).toEqual({ folderName: "Receipts", note: "Q4 receipts", expiresAt });
    w.outbox().splice(0);
    const before = w.outbox().length;
    const { receipt } = await send(w.drive, token, "taxi.txt", "taxi 12.40");
    expect(receipt).toEqual({ name: "taxi.txt", bytes: 10, blocked: false });

    const listed = await listFolder(w.drive, person(ADA), { folderId: folder.id });
    expect(listed.files).toHaveLength(1);
    const f = listed.files[0]!;
    expect(f).toMatchObject({ name: "taxi.txt", folderId: folder.id, space: { kind: "workspace" }, createdBy: { type: "link", id: shareId }, scan: "clean" });
    expect(await new Response((await readContent(w.drive, person(ADA), f.id)).object.body).text()).toBe("taxi 12.40");
    expect(w.usageRow()).toMatchObject({ used_bytes: 10, reserved_bytes: 0 });

    const events = w.outbox().slice(before);
    expect(events.map((e) => e.type)).toEqual(["com.admetos.drive.file.created"]);
    expect(events[0]!.data).toMatchObject({ by: { type: "link", id: shareId } });
    expect(() => DRIVE_EVENT_DATA["com.admetos.drive.file.created"].parse(events[0]!.data)).not.toThrow();
    expect(w.audit().filter((a) => a.actor_type === "link").map((a) => [a.action, a.actor_id])).toEqual([["file.created", shareId]]);
    expect(w.audit().find((a) => a.action === "folder.shared")).toMatchObject({ actor_type: "user", actor_id: ADA, target: folder.id });
    expect((await getFile(w.drive, person(ADA), f.id)).shares).toEqual([]);
    expect((w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId) as Record<string, number>)).toEqual({ used_files: 1, used_bytes: 10 });
  });

  it("tells a holder nothing about the folder beyond its name, not even what they sent", async () => {
    const w = world();
    const { folder, token } = await requested(w);
    const secret = await writeFile(w.drive, person(ADA), { folderId: folder.id, name: "salaries.xlsx", bytes: text("secret numbers") });
    // A clash with an existing name is a new file, and the answer is the same as without one.
    const { ticket, receipt } = await send(w.drive, token, "salaries.xlsx", "my own");
    expect(receipt).toEqual({ name: "salaries.xlsx", bytes: 6, blocked: false });
    expect(JSON.stringify(ticket)).not.toMatch(/fil_|ver_|salaries|Receipts/);
    const status = await requestUploadStatus(w.drive, token, ticket.uploadId, ticket.token);
    expect(Object.keys(status).sort()).toEqual(["expiresAt", "parts", "received", "status"]);
    expect(JSON.stringify(status)).not.toMatch(/fil_|ver_/);
    const files = (await listFolder(w.drive, person(ADA), { folderId: folder.id })).files;
    expect(files.map((f) => f.name)).toEqual(["salaries.xlsx", "salaries.xlsx"]);
    expect(await new Response((await readContent(w.drive, person(ADA), secret.id)).object.body).text()).toBe("secret numbers");
    // Identical bytes to a file already there still answer only the receipt.
    expect((await send(w.drive, token, "copy.txt", "secret numbers")).receipt).toEqual({ name: "copy.txt", bytes: 14, blocked: false });

    // The upload's own credential opens nothing on the ordinary routes, not even its status.
    await expect(uploadStatus(w.drive, ticket.uploadId, ticket.token)).rejects.toMatchObject({ code: "not_found" });
    await expect(putPart(w.drive, ticket.uploadId, ticket.token, 1, text("x"))).rejects.toMatchObject({ code: "not_found" });
    // A request token is not a view link.
    await expect(readLink(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    expect(await fileRequest(w.drive, token)).toEqual({ folderName: "Receipts", note: null, expiresAt: expect.any(String) });
  });

  it("answers an expired, revoked, wrong or malformed token, and a token for another request's upload, with the same not found", async () => {
    const w = world();
    const a = await requested(w, { expiresAt: new Date(w.clock.t + DAY).toISOString() });
    const b = await requestFiles(w.drive, person(ADA), a.folder.id, {});
    const t = await startRequestUpload(w.drive, a.token, { name: "x.txt", bytes: 1 });
    const gone = { code: "not_found", message: "No such request" };
    await expect(fileRequest(w.drive, "dfr_" + "x".repeat(40))).rejects.toMatchObject(gone);
    await expect(fileRequest(w.drive, "nonsense")).rejects.toMatchObject(gone);
    await expect(requestPutPart(w.drive, b.token, t.uploadId, t.token, 1, text("x"))).rejects.toMatchObject({ code: "not_found" });
    await unshare(w.drive, person(ADA), b.shareId);
    await expect(fileRequest(w.drive, b.token)).rejects.toMatchObject(gone);
    await expect(startRequestUpload(w.drive, b.token, { name: "y", bytes: 1 })).rejects.toMatchObject(gone);
    w.clock.t += DAY;
    await expect(fileRequest(w.drive, a.token)).rejects.toMatchObject(gone);
    await expect(requestPutPart(w.drive, a.token, t.uploadId, t.token, 1, text("x"))).rejects.toMatchObject(gone);

    // Over HTTP every one of them is the same 404 body.
    const app = createApp({ drive: w.drive, verifyAgent: () => Promise.reject(new Error("no")), verifyAccess: () => Promise.reject(new Error("no")) });
    const bodies = new Set<string>();
    for (const tok of [a.token, b.token, "dfr_" + "y".repeat(40), "nonsense"]) {
      const res = await app.request(`https://drive.test/r/${tok}`);
      expect(res.status).toBe(404);
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
  });

  it("holds its caps when uploads start at once, and gives back what an aborted or expired upload took", async () => {
    const w = world();
    const { token, shareId } = await requested(w, { maxFiles: 3, maxBytes: 100 });
    const tries = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => startRequestUpload(w.drive, token, { name: `f${i}`, bytes: 10 })));
    const ok = tries.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(3);
    for (const r of tries) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "quota_exceeded" });
    const used = () => w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId) as { used_files: number; used_bytes: number };
    expect(used()).toEqual({ used_files: 3, used_bytes: 30 });
    const [first, second] = ok.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof startRequestUpload>>>).value);
    await abortRequestUpload(w.drive, token, first!.uploadId, first!.token);
    expect(used()).toEqual({ used_files: 2, used_bytes: 20 });
    // Bytes are capped as well as files.
    await expect(startRequestUpload(w.drive, token, { name: "big", bytes: 81 })).rejects.toMatchObject({ code: "quota_exceeded" });
    await startRequestUpload(w.drive, token, { name: "fits", bytes: 80 });
    expect(used()).toEqual({ used_files: 3, used_bytes: 100 });
    // An upload left open past its day is swept and gives its share back.
    w.clock.t += 25 * 3600_000;
    await sweep(w.drive);
    expect(used()).toEqual({ used_files: 0, used_bytes: 0 });
    await expect(requestPutPart(w.drive, token, second!.uploadId, second!.token, 1, new Uint8Array(10))).rejects.toMatchObject({ code: "upload_closed" });
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
  });

  it("stops when its folder is trashed, even mid-upload, and when its maker leaves the workspace", async () => {
    const w = world();
    const { folder, token } = await requested(w);
    const t = await startRequestUpload(w.drive, token, { name: "late.txt", bytes: 4 });
    await requestPutPart(w.drive, token, t.uploadId, t.token, 1, text("late"));
    await trash(w.drive, person(ADA), folder.id);
    await expect(fileRequest(w.drive, token)).rejects.toMatchObject({ code: "not_found" });
    await expect(completeRequestUpload(w.drive, token, t.uploadId, t.token)).rejects.toMatchObject({ code: "not_found" });

    const other = await createFolder(w.drive, person(BOB), { parentId: null, name: "Bob's" });
    const r = await requestFiles(w.drive, person(BOB), other.id, {});
    expect((await fileRequest(w.drive, r.token)).folderName).toBe("Bob's");
    const left = { id: "evt_left0002", source: "adm://accounts", type: "com.admetos.accounts.member.removed", orgid: ORG, data: { org: ORG, memberId: "mem_bob00001", userId: BOB, role: "member", reason: "removed", by: ADA } };
    expect(await applyAccountsEvent(w.drive, left)).toBe(true);
    await expect(fileRequest(w.drive, r.token)).rejects.toMatchObject({ code: "not_found" });
  });

  it("is made only by a person who may put a link on the folder, never by an agent or a viewer", async () => {
    const w = world();
    const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "Shared" });
    await expect(requestFiles(w.drive, agent(), folder.id, {})).rejects.toMatchObject({ code: "forbidden" });
    // Bob's private folder: shared with Ada as a viewer, then as an editor. Neither may open it to outsiders.
    const mine = await createFolder(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, parentId: null, name: "Mine" });
    const s = await share(w.drive, person(BOB), mine.id, { grantee: { kind: "person", userId: ADA }, role: "viewer" });
    await expect(requestFiles(w.drive, person(ADA), mine.id, {})).rejects.toMatchObject({ code: "forbidden" });
    await unshare(w.drive, person(BOB), s.shareId);
    await share(w.drive, person(BOB), mine.id, { grantee: { kind: "person", userId: ADA }, role: "editor" });
    await expect(requestFiles(w.drive, person(ADA), mine.id, {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(requestFiles(w.drive, person(CAROL), mine.id, {})).rejects.toMatchObject({ code: "not_found" });
    // Its owner may.
    expect((await requestFiles(w.drive, person(BOB), mine.id, {})).token).toMatch(/^dfr_/);
    // The service binding is no wider than the function.
    expect(await w.service.requestFiles({ orgId: ORG, userId: CAROL, role: "member", personal: false }, mine.id, {})).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses an end past 30 days, a long note and caps past their maxima", async () => {
    const w = world();
    const folder = await createFolder(w.drive, person(ADA), { parentId: null, name: "F" });
    const at = (days: number) => new Date(w.clock.t + days * DAY).toISOString();
    await expect(requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(31) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(-1) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { note: "x".repeat(201) })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { note: "two\nlines" })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxFiles: DRIVE_REQUEST.files.max + 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxBytes: DRIVE_REQUEST.bytes.max + 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(requestFiles(w.drive, person(ADA), folder.id, { maxFiles: 0 })).rejects.toMatchObject({ code: "invalid" });
    expect((await requestFiles(w.drive, person(ADA), folder.id, { expiresAt: at(30) })).expiresAt).toBe(at(30));
  });

  it("scans what is sent, blocks it, and says so to the holder and nobody else", async () => {
    const w = world();
    const { folder, token, shareId } = await requested(w);
    const { receipt } = await send(w.drive, token, "e.txt", EICAR);
    expect(receipt).toEqual({ name: "e.txt", bytes: EICAR.length, blocked: true });
    const [f] = (await listFolder(w.drive, person(ADA), { folderId: folder.id })).files;
    expect(f).toMatchObject({ scan: "blocked", createdBy: { type: "link", id: shareId } });
    await expect(readContent(w.drive, person(ADA, "owner"), f!.id)).rejects.toMatchObject({ code: "blocked" });
    expect(w.outbox().map((e) => e.type)).toContain("com.admetos.drive.file.blocked");
  });

  it("counts against the space's quota", async () => {
    const w = world();
    await setQuota(w.drive, person(ADA, "admin"), 100);
    const { token, shareId } = await requested(w);
    await startRequestUpload(w.drive, token, { name: "a", bytes: 60 });
    await expect(startRequestUpload(w.drive, token, { name: "b", bytes: 60 })).rejects.toMatchObject({ code: "quota_exceeded" });
    // The refusal gave back what it took from the request.
    expect(w.raw.prepare("SELECT used_files, used_bytes FROM share WHERE id = ?").get(shareId)).toEqual({ used_files: 1, used_bytes: 60 });
  });

  it("takes a file in parts through the request's routes, and revoking ends what is still open", async () => {
    const w = world();
    const { token, shareId } = await requested(w);
    const t = await startRequestUpload(w.drive, token, { name: "big.bin", bytes: DRIVE_PART_BYTES + 3 });
    expect(t).toMatchObject({ parts: 2, url: `https://drive.test/r/${token}/uploads/${t.uploadId}` });
    await requestPutPart(w.drive, token, t.uploadId, t.token, 1, new Uint8Array(DRIVE_PART_BYTES));
    expect((await requestUploadStatus(w.drive, token, t.uploadId, t.token)).received).toEqual([1]);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: DRIVE_PART_BYTES + 3 });
    await unshare(w.drive, person(ADA), shareId);
    expect(w.usageRow()).toMatchObject({ reserved_bytes: 0 });
    expect((w.raw.prepare("SELECT status FROM upload WHERE id = ?").get(t.uploadId) as { status: string }).status).toBe("aborted");
  });

  it("serves the holder over HTTP with CORS, no caching, and a rate limit per request and per address", async () => {
    const w = world();
    const { token } = await requested(w, { note: "Hi" });
    const app = createApp({
      drive: w.drive,
      verifyAgent: () => Promise.reject(new Error("no")),
      verifyAccess: () => Promise.reject(new Error("no")),
      limiter: memoryLimiter({ now: () => w.clock.t }),
      requestLimits: { token: 6, address: 100 },
    });
    const req = (path: string, init: RequestInit = {}, ip = "203.0.113.5") => app.request(`https://drive.test${path}`, { ...init, headers: { "cf-connecting-ip": ip, ...(init.headers ?? {}) } });
    const info = await req(`/r/${token}`);
    expect(info.status).toBe(200);
    expect(info.headers.get("cache-control")).toBe("no-store");
    expect(info.headers.get("access-control-allow-origin")).toBeTruthy();
    expect(await info.json()).toMatchObject({ folderName: "Receipts", note: "Hi" });
    const start = await req(`/r/${token}/uploads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "a.txt", bytes: 2 }) });
    expect(start.status).toBe(201);
    const t = (await start.json()) as { uploadId: string; token: string };
    const auth = { authorization: `Bearer ${t.token}` };
    expect((await req(`/r/${token}/uploads/${t.uploadId}/parts/1`, { method: "PUT", headers: auth, body: "hi" })).status).toBe(200);
    expect((await req(`/r/${token}/uploads/${t.uploadId}`, { headers: auth })).status).toBe(200);
    const done = await req(`/r/${token}/uploads/${t.uploadId}/complete`, { method: "POST", headers: auth });
    expect(await done.json()).toEqual({ name: "a.txt", bytes: 2, blocked: false });
    // Five calls so far; the sixth fits, the seventh waits, and so does a wrong token from another address once that one is spent.
    expect((await req(`/r/${token}`)).status).toBe(200);
    const limited = await req(`/r/${token}`, {}, "198.51.100.7");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    w.clock.t += 60_000;
    expect((await req(`/r/${token}`)).status).toBe(200);
    // The service binding counts the same way.
    const svc = driveService(w.drive, { limiter: memoryLimiter({ now: () => w.clock.t }), requestLimits: { token: 100, address: 1 } });
    expect(await svc.fileRequest({ token, address: "192.0.2.1" })).toMatchObject({ ok: true });
    expect(await svc.fileRequest({ token: "dfr_" + "z".repeat(40), address: "192.0.2.1" })).toMatchObject({ ok: false, code: "rate_limited" });
  });
});
