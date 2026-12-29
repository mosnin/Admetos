import { describe, expect, it, vi } from "vitest";
import { DRIVE_PART_BYTES, type FilesTransfer } from "@admetos/contracts";
import {
  abortUpload,
  completeUpload,
  createFolder,
  discardTransfer,
  pendingTransfers,
  putPart,
  quarantine,
  readContent,
  resumeTransfer,
  retryUploadCheck,
  share,
  startUpload,
  sweep,
  uploadStatus,
  type Principal,
} from "../src/drive.js";
import { reviewDrop } from "../src/drop.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, person, text, world } from "./harness.js";

const session = (filesSession = "first"): Principal => ({ ...person(ADA), filesSession }) as Principal;
const input = (r: FilesTransfer) => ({ id: r.id, revision: r.revision, review: r.review!.proof });
const pending = { code: "inspection_held" };

async function prepare(data = text("whole"), folder?: boolean) {
  const w = world(),
    d = w.drive;
  const who = session();
  if (who.kind !== "person") throw new Error("person");
  const dir = folder
    ? await createFolder(d, who, { name: "Personal", parentId: null, space: { kind: "private", userId: ADA } })
    : undefined;
  const scope = await reviewDrop(d, who, { op: "reviewDrop", space: dir ? "private" : "workspace", folder: dir?.id ?? null });
  d.requireScanner = true;
  const scanner = vi.fn(async () => {
    throw new Error("engine busy");
  });
  d.scanner = { managed: true, scan: scanner };
  const ticket = await startUpload(d, who, {
    name: "Notes.bin",
    bytes: data.byteLength,
    resumable: true,
    startIntent: crypto.randomUUID(),
    folderId: dir?.id,
    drop: scope.approval,
  });
  const { uploadId: id, token } = ticket;
  for (let n = 1; n <= ticket.parts; n++) await putPart(d, id, token, n, data.slice((n - 1) * ticket.partBytes, n * ticket.partBytes));
  const complete = vi.spyOn(d.blobs, "completeMultipart");
  await expect(completeUpload(d, id, token, "reject")).rejects.toMatchObject(pending);
  const list = async (p: Principal = who) => (await pendingTransfers(d, p)).items;
  const held = (await list())[0]!;
  expect(held.id).toBe(id);
  expect(held.inspection).toEqual({ attempts: 1, retryAt: new Date(w.clock.t + 15000).toISOString() });
  expect(scanner).toHaveBeenCalledOnce();
  return { ...w, d, who, held, list, token, id, dir, complete, scanner };
}

describe("Sealed browser uploads after an inspection outage", () => {
  it("keeps multipart originals immutable, rechecks the full object exactly once and accounts for one clean publication", async () => {
    const data = new Uint8Array(DRIVE_PART_BYTES + 10).fill(7);
    data.set(text("last bytes"), DRIVE_PART_BYTES);
    const { d, id, token, held, who, clock, complete, raw, usageRow, list, scanner } = await prepare(data);
    expect(complete).toHaveBeenCalledOnce();
    expect(usageRow()).toMatchObject({ reserved_bytes: data.byteLength, used_bytes: 0 });
    for (const table of ["file", "file_version", "file_text", "preview"])
      expect(raw.prepare("SELECT count(*) n FROM " + table).get()).toEqual({ n: 0 });
    await expect(uploadStatus(d, id, token)).rejects.toMatchObject(pending);
    await expect(completeUpload(d, id, token)).rejects.toMatchObject(pending);
    await expect(resumeTransfer(d, who, { ...input(held), proof: "x" })).rejects.toMatchObject(pending);
    await expect(putPart(d, id, token, 2, text("other data"))).rejects.toMatchObject({ code: "upload_closed" });
    await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject({ code: "rate_limited" });
    expect(scanner).toHaveBeenCalledOnce();
    clock.t += 6 * 60_000;
    await sweep(d);
    expect(await list()).toEqual([held]);
    expect(scanner).toHaveBeenCalledOnce();
    let seen = 0;
    d.scanner = {
      managed: true,
      async scan({ open }) {
        const bytes = new Uint8Array(await new Response(await open!()).arrayBuffer());
        expect(Buffer.compare(bytes, data)).toBe(0);
        seen++;
        return "clean";
      },
    };
    const winner = await Promise.allSettled([retryUploadCheck(d, who, input(held)), retryUploadCheck(d, who, input(held))]);
    expect(winner.filter((r) => r.status === "rejected")).toHaveLength(1);
    const r = winner.find((r) => r.status === "fulfilled");
    if (!r) throw new Error("missing winner");
    expect(seen).toBe(1);
    expect(complete).toHaveBeenCalledOnce();
    const file = await readContent(d, who, r.value.id);
    expect(Buffer.compare(new Uint8Array(await new Response(file.object.body).arrayBuffer()), data)).toBe(0);
    expect(raw.prepare("SELECT id,inspection FROM file_version").all()).toEqual([{ id: r.value.version, inspection: "managed" }]);
    expect(usageRow()).toMatchObject({ used_bytes: data.byteLength, reserved_bytes: 0 });
    expect(await list()).toEqual([]);
    await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject({ code: "not_found" });
  });
  it("limits visibility and confirms a fresh session, principal and audience", async () => {
    const { d, held, clock, list, service, scanner } = await prepare();
    clock.t += 15_000;
    const someone = person(BOB, "owner");
    expect((await quarantine(d, someone)).items).toEqual([]);
    expect(await list(someone)).toEqual([]);
    const retry = (p: Principal) => retryUploadCheck(d, p, input(held));
    for (const p of [someone, person(ADA, "owner", OTHER_ORG)]) await expect(retry(p)).rejects.toMatchObject({ code: "not_found" });
    await expect(retry(person(ADA, "owner", ORG, { consent: "app" }))).rejects.toMatchObject({ code: "forbidden" });
    await expect(retry(session("other"))).rejects.toMatchObject({ code: "conflict" });
    expect(JSON.stringify(held)).not.toMatch(/sha256|token|dut_|object_key/);
    expect(scanner).toHaveBeenCalledOnce();
    const b = { userId: BOB, orgId: ORG, role: "owner" as const, personal: false };
    expect(await service.command(b, { op: "retryUploadCheck", ...input(held) })).toMatchObject({ ok: false, code: "not_found" });
    d.scanner = {
      managed: true,
      async scan() {
        return "clean";
      },
    };
    const fresh = session("other");
    const current = (await list(fresh))[0]!;
    await expect(retryUploadCheck(d, fresh, input(current))).resolves.toHaveProperty("version");
  });
  it("does not extend the original destination review when an inherited grant changes", async () => {
    const { d, dir, who, held, list, clock, scanner } = await prepare(text("grant"), true);
    clock.t += 15_000;
    await share(d, who, dir!.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    expect((await list())[0]).toMatchObject({ destination: null });
    await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject({ code: "conflict" });
    expect(scanner).toHaveBeenCalledOnce();
    await discardTransfer(d, who, held.id, held.revision);
    expect(await list()).toEqual([]);
  });
  it("checks the destination again at publication, even when access changes inside the scanner", async () => {
    const { d, dir, who, held, clock, usageRow } = await prepare(text("check"), true);
    clock.t += 15_000;
    d.scanner = {
      managed: true,
      async scan() {
        await share(d, who, dir!.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
        return "clean";
      },
    };
    await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject({ code: "conflict" });
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
  });
  it("never falls back to basic inspection, retires the old transfer, and caps repeated failures", async () => {
    const { d, who, held, list, clock, token, id, scanner } = await prepare();
    clock.t += 15_000;
    d.requireScanner = false;
    d.scanner = undefined;
    await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject(pending);
    d.scanner = { managed: true, scan: scanner };
    for (let i = 1; i <= 5; i++) {
      const row = (await list())[0]!;
      clock.t = Date.parse(row.inspection!.retryAt!);
      await expect(retryUploadCheck(d, who, input(row))).rejects.toMatchObject(pending);
      await expect(discardTransfer(d, who, id, row.revision)).rejects.toMatchObject({ code: "conflict" });
      await expect(abortUpload(d, id, token)).rejects.toMatchObject({ code: "not_found" });
    }
    expect(scanner).toHaveBeenCalledTimes(6);
    const last = (await list())[0]!;
    expect(last.inspection).toEqual({ attempts: 6 });
    clock.t += 60 * 60_000;
    await expect(retryUploadCheck(d, who, input(last))).rejects.toMatchObject({ code: "rate_limited" });
    await discardTransfer(d, who, id, last.revision);
    expect(await list()).toEqual([]);
  });
  it.each(["discard", "cancel after a lost reply", "expire", "block"])("reclaims sealed bytes once on %s", async (mode) => {
    const { d, who, held, id, list, clock, usageRow, raw, token } = await prepare();
    const obj = raw.prepare("SELECT object_key AS k FROM upload").get() as { k: string };
    expect(await d.blobs.get(obj.k)).toBeTruthy();
    if (mode === "discard") await discardTransfer(d, who, id, held.revision);
    if (mode === "cancel after a lost reply") await abortUpload(d, id, token);
    if (mode === "expire") clock.t = Date.parse(held.expiresAt);
    if (mode === "block") {
      clock.t += 15_000;
      d.scanner = {
        managed: true,
        async scan() {
          return "blocked";
        },
      };
      await expect(retryUploadCheck(d, who, input(held))).rejects.toMatchObject({ code: "blocked" });
    }
    await sweep(d);
    expect(await list()).toEqual([]);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(await d.blobs.get(obj.k)).toBeNull();
    expect(raw.prepare("SELECT count(*) n FROM file_version").get()).toEqual({ n: 0 });
  });
});
