import { describe, it, expect } from "vitest";
import type { HandoffReplies } from "@admetos/contracts";
import {
  applyAccountsEvent,
  createFolder,
  getFile,
  listFolder,
  readLink,
  readSigned,
  readZip,
  renameFile,
  requestFiles,
  share,
  signedUrl,
  startUpload,
  writeFile,
  zipUrl,
} from "../src/drive.js";
import { command } from "../src/commands.js";
import { ADA, BOB, CAROL, ORG, person, world, text } from "./harness.js";
const role = { memberRole: "member" as const };
async function setup() {
  const w = world(),
    d = w.drive,
    manager = person(ADA),
    recipient = person(BOB),
    reader = person(CAROL);
  const space = { kind: "private" as const, userId: ADA };
  const folder = await createFolder(d, manager, { space, parentId: null, name: "Project" });
  const sub = await createFolder(d, manager, { space, parentId: folder.id, name: "Private" });
  const input = { name: "Brief.md", folderId: sub.id, space, bytes: text("First") };
  const first = await writeFile(d, manager, input);
  const file = await writeFile(d, manager, { ...input, replaceFileId: first.id, bytes: text("Second") });
  const preview = (id = folder.id) => command(d, manager, { op: "handoffPreview", id }) as Promise<HandoffReplies["handoffPreview"]>;
  const send = async (former: "none" | "viewer" | "editor" = "none", id = folder.id, keepLinks = false) => {
    const view = await preview(id);
    const result = (await command(d, manager, { op: "offerHandoff", id, recipient: BOB, digest: view.digest, former, keepLinks }, role)) as {
      id: string;
    };
    return result.id;
  };
  const accept = (id: string) => command(d, recipient, { op: "answerHandoff", id, decision: "accept", sender: ADA }, role);
  const pending = (p = recipient) => command(d, p, { op: "handoffs" }) as Promise<HandoffReplies["handoffs"]>;
  return { ...w, d, manager, recipient, reader, folder, sub, first, input, file, preview, send, accept, pending };
}
describe("workspace handoff", () => {
  it("reports the present manager for every visible descendant and hides that fact until access is granted", async () => {
    const { d, manager, recipient, file, folder, send, accept } = await setup();
    const who = (p: typeof manager, id: string) => command(d, p, { op: "metadata", id });
    const pending = await send("viewer");
    expect(await who(manager, file.id)).toMatchObject({ privateManager: ADA });
    await expect(who(recipient, file.id)).rejects.toThrow();
    await accept(pending);
    for (const id of [file.id, folder.id]) {
      expect(await who(manager, id)).toMatchObject({ privateManager: BOB, writable: false });
      expect(await who(recipient, id)).toMatchObject({ privateManager: BOB, writable: true });
    }
  });
  it("moves a complete tree after explicit acceptance, preserves history and quota, cuts off old tickets and keeps a selected viewer link", async () => {
    const { d, manager, recipient, reader, file, sub, folder, preview, send, accept, pending, usageRow } = await setup();
    const share1 = await share(d, manager, file.id, {
      grantee: { kind: "link" },
      role: "viewer",
      expiresAt: new Date(d.now() + 86400000).toISOString(),
    });
    const token = share1.linkUrl!.split("/").at(-1)!;
    await share(d, manager, file.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const intake = await requestFiles(d, manager, sub.id, {});
    const requests = (p: typeof manager) => command(d, p, { op: "uploadLinks", folder: sub.id });
    expect(await requests(manager)).toMatchObject({ items: [{ id: intake.shareId }] });
    const url = new URL((await signedUrl(d, manager, file.id)).url);
    const signed = () =>
      readSigned(d, file.id, file.versionId, Number(url.searchParams.get("exp")), url.searchParams.get("d")!, url.searchParams.get("sig")!);
    const zip = new URL((await zipUrl(d, manager, folder.id)).url);
    const oldZip = () => readZip(d, zip.pathname.split("/").at(-1)!, Number(zip.searchParams.get("exp")), zip.searchParams.get("sig")!);
    const before = usageRow();
    expect(await preview()).toMatchObject({ files: 1, folders: 2, versions: 2, links: 1, endLinks: 1, applications: 0 });
    const id = await send("viewer", folder.id, true);
    expect((await pending()).items[0]).toMatchObject({ from: ADA, to: BOB, name: folder.name, files: 1 });
    expect((await pending(reader)).items).toEqual([]);
    await expect(getFile(d, recipient, file.id)).rejects.toThrow();
    await expect(command(d, reader, { op: "answerHandoff", id, sender: ADA, decision: "accept" }, role)).rejects.toThrow();
    await expect(command(d, recipient, { op: "answerHandoff", id, sender: ADA, decision: "accept" })).rejects.toThrow();
    await accept(id);
    expect(await requests(recipient)).toEqual({ items: [] });
    await expect(requests(manager)).rejects.toThrow();
    expect((await pending()).items).toEqual([]);
    await expect(accept(id)).rejects.toThrow();
    expect((await getFile(d, recipient, file.id)).versions.map((v) => v.version)).toEqual([2, 1]);
    expect((await listFolder(d, recipient, { space: { kind: "private", userId: BOB } })).folders.map((f) => f.id)).toContain(folder.id);
    expect((await getFile(d, manager, file.id)).file.space).toEqual({ kind: "private", userId: BOB });
    await expect(renameFile(d, manager, file.id, "Blocked")).rejects.toThrow();
    await renameFile(d, recipient, file.id, "New brief");
    expect((await getFile(d, reader, file.id)).file.name).toBe("New brief");
    await expect(signed()).rejects.toThrow();
    await expect(oldZip()).rejects.toThrow();
    expect(await readLink(d, token)).toBeDefined();
    expect(usageRow()).toEqual(before);
  });
  it("requires a trusted roster and closes direct access when no former access was chosen", async () => {
    const { d, file, manager, recipient, reader, preview, send, accept } = await setup();
    await share(d, manager, file.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(d.now() + 86400_000).toISOString() });
    await share(d, manager, file.folderId!, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    const plan = await preview(file.id);
    expect(plan.inherited).toBe(1);
    await expect(
      command(d, manager, { op: "offerHandoff", id: file.id, recipient: BOB, digest: plan.digest, former: "none", keepLinks: false }),
    ).rejects.toThrow();
    await expect(command(d, reader, { op: "handoffPreview", id: file.id })).rejects.toThrow();
    await accept(await send("none", file.id));
    await expect(getFile(d, manager, file.id)).rejects.toThrow();
    await expect(getFile(d, reader, file.id)).rejects.toThrow();
    const now = await getFile(d, recipient, file.id);
    expect(now.file.folderId).toBeNull();
    expect(now.shares.length).toBe(0);
  });
  it("refuses changed descendants and lets either side end the offer", async () => {
    const { d, file, manager, recipient, send, accept, pending } = await setup();
    const first = await send();
    await renameFile(d, manager, file.id, "New");
    await expect(accept(first)).rejects.toMatchObject({ code: "conflict" });
    await command(d, recipient, { op: "answerHandoff", decision: "decline", id: first });
    const another = await send();
    await command(d, manager, { op: "answerHandoff", decision: "cancel", id: another });
    expect((await pending()).items).toEqual([]);
    await expect(accept(another)).rejects.toThrow();
  });
  it("rejects in-progress uploads, stale role changes, expired invitations and added grants", async () => {
    const { d, file, manager, clock, send, accept, preview, recipient } = await setup();
    const id = await send();
    await share(d, manager, file.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    await expect(accept(id)).rejects.toMatchObject({ code: "conflict" });
    clock.t += 8 * 86400000;
    await expect(accept(id)).rejects.toThrow();
    const next = await send();
    await startUpload(d, manager, { replaceFileId: file.id, name: file.name, bytes: 100 });
    await expect(preview()).rejects.toMatchObject({ code: "conflict" });
    await expect(accept(next)).rejects.toMatchObject({ code: "conflict" });
    await expect(getFile(d, recipient, file.id)).rejects.toThrow();
  });
  it("surfaces departures only to managers, supports signed-off review, and cancels a pending handoff on rejoin", async () => {
    const { d, manager, folder } = await setup();
    const admin = person(CAROL, "admin"),
      recipient = person(BOB);
    const member = (v: number) => ({
      id: "evt_offboard000" + v,
      type: "com.admetos.accounts.member." + (v === 1 ? "removed" : "role_changed"),
      orgid: ORG,
      source: "adm://accounts",
      data: {
        org: ORG,
        userId: ADA,
        by: CAROL,
        memberId: "mem_ada00001",
        role: "member",
        membershipVersion: v,
        ...(v === 1 ? { reason: "removed" } : { previousRole: "member" }),
      },
    });
    expect(await applyAccountsEvent(d, member(1))).toBe(true);
    const exits = async () => (await command(d, admin, { op: "exitReview" })) as HandoffReplies["exitReview"];
    await expect(command(d, recipient, { op: "exitReview" })).rejects.toThrow();
    const row = (await exits()).items[0]!;
    expect(row).toMatchObject({ ref: ADA, files: 1, folders: 2 });
    expect(await command(d, admin, { op: "exitItems", kind: "member", ref: ADA })).toMatchObject({ items: [{ id: folder.id }] });
    const review = { op: "exitSignoff" as const, kind: "member" as const, ref: ADA, at: row.at, note: "Archive checked", reviewed: true };
    await command(d, admin, review);
    expect((await exits()).items[0]?.signoff?.by).toBe(CAROL);
    const view = (await command(d, admin, { op: "handoffPreview", id: folder.id })) as HandoffReplies["handoffPreview"];
    const { id } = (await command(
      d,
      admin,
      { op: "offerHandoff", id: folder.id, recipient: BOB, digest: view.digest, former: "none", keepLinks: false },
      role,
    )) as { id: string };
    await expect(command(d, recipient, { op: "answerHandoff", id, sender: CAROL, decision: "accept" }, role)).rejects.toThrow();
    await applyAccountsEvent(d, member(2));
    expect((await exits()).items).toEqual([]);
    await expect(
      command(d, recipient, { op: "answerHandoff", id, sender: CAROL, decision: "accept" }, { memberRole: "admin" }),
    ).rejects.toThrow();
    expect((await listFolder(d, manager, { space: { kind: "private", userId: ADA } })).folders).toHaveLength(1);
  });
});
