import { describe, it, expect } from "vitest";
import type { DropApproval, TreeTransferCommand, TreeTransferReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  completeUpload,
  putPart,
  startUpload,
  abortUpload,
  createFolder,
  renameFolder,
  resumeTransfer,
  share,
  sweep,
  trash,
  type Principal,
} from "../src/drive.js";
import { reviewDrop } from "../src/drop.js";
import type { Person } from "../src/guest.js";
import { sha256Hex } from "../src/util.js";
import { ADA, BOB, person, text, world } from "./harness.js";

async function setup(empty: number[] = []) {
  const w = world(),
    d = w.drive;
  const owner = { ...person(ADA, "owner"), filesSession: "one" } as Person;
  const later = { ...owner, filesSession: "two" };
  const member = { ...person(BOB), filesSession: "other" } as Person;
  const space = { kind: "private" as const, userId: ADA };
  const home = await createFolder(d, owner, { space, parentId: null, name: "Imports" });
  const review = await reviewDrop(d, owner, { op: "reviewDrop", space: "private", folder: home.id });
  const input = {
    op: "startFolderTransfer" as const,
    space: "private",
    name: "April",
    drop: review.approval,
    empty,
    files: 3,
    folders: 2,
    bytes: 9,
    fingerprint: await sha256Hex("orig"),
  };
  const send = <T extends TreeTransferCommand>(p: Principal, a: T) => command(d, p, a) as Promise<TreeTransferReplies[T["op"]]>;
  const drop = await send(owner, input);
  const id = drop.tree!.id,
    key = { id, revision: 1, fingerprint: input.fingerprint };
  const check = { ...key, op: "reviewFolderTransfer" as const };
  const inspect = () => send(later, check);
  const list = (p: Principal = owner) => send(p, { op: "folderTransfers" });
  const at = (approval: DropApproval, slot: number) => ({ ...approval, tree: { ...approval.tree!, slot } });
  const dir = (p: Person, approval: DropApproval, slot = 0, parentId = home.id, name = slot === 0 ? input.name : "Art") =>
    createFolder(d, p, { space, parentId, drop: at(approval, slot), name });
  const file = (p: Person, approval: DropApproval, slot: number, folderId: string, startIntent = crypto.randomUUID()) =>
    startUpload(d, p, { space, folderId, name: "Photo" + slot + ".txt", bytes: 3, resumable: true, startIntent, drop: at(approval, slot) });
  const resume = (proof: string, p: Person = later) => send(p, { op: "resumeFolderTransfer", ...key, proof });
  return { ...w, d, owner, later, member, send, home, input, id, drop, check, inspect, resume, list, dir, file };
}
const stale = { code: "conflict" };
describe("Folder upload recovery", () => {
  it("restores an interrupted tree without remaking directories, recharging finished bytes or silently resending a part", async () => {
    const { d, owner, later, send, input, id, drop, list, dir, file, inspect, resume, usageRow, raw } = await setup();
    expect(await send(owner, input)).toEqual(drop);
    const root = await dir(owner, drop),
      child = await dir(owner, drop, 1, root.id);
    expect((await dir(owner, drop)).id).toBe(root.id);
    const a = await file(owner, drop, 0, root.id);
    await putPart(d, a.uploadId, a.token, 1, text("one"));
    await completeUpload(d, a.uploadId, a.token);
    const intent = crypto.randomUUID();
    const b = await file(owner, drop, 1, child.id, intent);
    expect((await file(owner, drop, 1, child.id, intent)).uploadId).toBe(b.uploadId);
    const before = await inspect();
    await putPart(d, b.uploadId, b.token, 1, text("two"));
    await expect(resume(before.proof)).rejects.toMatchObject(stale);
    expect(await list()).toMatchObject([{ id, saved: 1, createdFolders: 2, started: 2, files: 3, revision: 1 }]);
    expect(JSON.stringify(await list())).not.toContain("Photo");
    const preview = await inspect();
    expect(preview).toMatchObject({
      destination: { audience: "self", name: "Imports" },
      folders: [0, 1],
      files: [
        { slot: 0, state: "saved" },
        { slot: 1, state: "reserved", transfer: { received: [1] } },
      ],
    });
    await expect(resume(preview.proof, owner)).rejects.toMatchObject(stale);
    const newDrop = await resume(preview.proof);
    expect(newDrop.tree!.revision).toBe(2);
    expect(newDrop.expires).toBe(drop.expires);
    await expect(resume(preview.proof)).rejects.toMatchObject(stale);
    await expect(file(owner, drop, 2, root.id)).rejects.toMatchObject(stale);
    await expect(file(later, newDrop, 0, child.id)).rejects.toMatchObject(stale);
    expect(usageRow()).toMatchObject({ used_bytes: 3, reserved_bytes: 3 });
    const t = preview.files[1]!.transfer!;
    const advanced = await resumeTransfer(d, later, {
      id: t.id,
      revision: t.revision,
      review: t.review!.proof,
      proof: await sha256Hex("1=" + (await sha256Hex("two"))),
    });
    await completeUpload(d, advanced.uploadId, advanced.token);
    expect((await dir(later, newDrop)).id).toBe(root.id);
    expect((await dir(later, newDrop, 1, root.id)).id).toBe(child.id);
    const c = await file(later, newDrop, 2, child.id);
    await putPart(d, c.uploadId, c.token, 1, text("end"));
    await completeUpload(d, c.uploadId, c.token);
    expect(await list()).toEqual([]);
    expect(usageRow()).toMatchObject({ used_bytes: 9, reserved_bytes: 0 });
    expect(raw.prepare("SELECT COUNT(*) n FROM folder").get()).toMatchObject({ n: 3 });
  });
  it("serializes competing starts and claims, preserves an explicit discard and ignores changed paths", async () => {
    const { owner, d, drop, list, dir, file, inspect, resume, usageRow, later } = await setup();
    const root = await dir(owner, drop);
    const attempts = await Promise.allSettled([file(owner, drop, 0, root.id), file(owner, drop, 0, root.id)]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(usageRow()?.reserved_bytes).toBe(3);
    const won = attempts.find((r) => r.status === "fulfilled")!;
    await abortUpload(d, won.value.uploadId, won.value.token);
    expect(usageRow()?.reserved_bytes).toBe(0);
    const preview = await inspect();
    expect(preview.files).toEqual([{ slot: 0, state: "discarded" }]);
    const requests = await Promise.allSettled([resume(preview.proof), resume(preview.proof)]);
    expect(requests.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const granted = requests.find((r) => r.status === "fulfilled")!.value;
    expect(await list()).toMatchObject([{ revision: 2 }]);
    await expect(file(later, granted, 0, root.id)).rejects.toMatchObject(stale);
    await renameFolder(d, owner, root.id, "Changed destination");
    await expect(dir(later, granted)).rejects.toMatchObject(stale);
    await expect(file(later, granted, 2, root.id)).rejects.toMatchObject(stale);
    await renameFolder(d, owner, root.id, "April");
    await expect(dir(later, granted)).rejects.toMatchObject(stale);
    await trash(d, owner, root.id);
    await expect(dir(later, granted)).rejects.toMatchObject(stale);
  });
  it("does not revive canceled files or empty directories and leaves other reservations intact", async () => {
    const { d, drop, list, inspect, send, id, dir, file, owner, member, usageRow, resume } = await setup([1]);
    const root = await dir(owner, drop);
    const old = await inspect();
    const t = await file(owner, drop, 0, root.id);
    const cancel = { op: "cancelFolderEntries" as const, id, revision: 1, files: [0, 1], empty: [1] };
    await expect(send(member, cancel)).rejects.toMatchObject({ code: "not_found" });
    await send(owner, cancel);
    await send(owner, cancel);
    expect(await list()).toMatchObject([{ saved: 0, started: 2, discarded: 1, createdFolders: 1 }]);
    expect((await inspect()).files).toMatchObject([
      { slot: 0, state: "reserved" },
      { slot: 1, state: "discarded" },
    ]);
    await expect(file(owner, drop, 1, root.id)).rejects.toMatchObject(stale);
    await expect(dir(owner, drop, 1, root.id, "Empty")).rejects.toMatchObject(stale);
    await expect(resume(old.proof)).rejects.toMatchObject(stale);
    expect(usageRow()?.reserved_bytes).toBe(3);
    await abortUpload(d, t.uploadId, t.token);
    expect(await list()).toMatchObject([{ discarded: 2 }]);
    await send(owner, { ...cancel, files: [2], empty: [] });
    expect(await list()).toEqual([]);
    expect(usageRow()?.reserved_bytes).toBe(0);
  });
  it("still offers unstarted empty directories and detects changed branches before takeover", async () => {
    const a = await setup([1]);
    const dir = await a.dir(a.owner, a.drop);
    await a.send(a.owner, { op: "cancelFolderEntries", id: a.id, revision: 1, files: [0, 1, 2], empty: [] });
    expect(await a.list()).toHaveLength(1);
    await a.dir(a.owner, a.drop, 1, dir.id, "Empty");
    expect(await a.list()).toEqual([]);
    for (const change of ["share", "rename", "trash"]) {
      const t = await setup();
      const root = await t.dir(t.owner, t.drop),
        child = await t.dir(t.owner, t.drop, 1, root.id);
      const initial = await t.inspect();
      if (change === "share") await share(t.d, t.owner, child.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
      if (change === "rename") await renameFolder(t.d, t.owner, child.id, "Another");
      if (change === "trash") await trash(t.d, t.owner, child.id);
      await expect(t.inspect()).rejects.toMatchObject(stale);
      await expect(t.resume(initial.proof)).rejects.toMatchObject(stale);
    }
  });
  it("keeps a reservation after forgetting a folder but rejects new files and removes the private map at expiry", async () => {
    const { owner, d, drop, list, dir, file, id, send, usageRow, member, raw } = await setup();
    const root = await dir(owner, drop);
    await file(owner, drop, 0, root.id);
    const forget = { op: "forgetFolderTransfer" as const, id, revision: 1 };
    await expect(send(member, forget)).rejects.toMatchObject({ code: "not_found" });
    await send(owner, forget);
    expect(await list()).toEqual([]);
    await expect(file(owner, drop, 2, root.id)).rejects.toMatchObject(stale);
    expect(usageRow()?.reserved_bytes).toBe(3);
    expect(raw.prepare("SELECT count(*) n FROM files_tree_slot").get()).toMatchObject({ n: 0 });
    const other = await setup();
    await other.dir(other.owner, other.drop);
    other.clock.t = other.drop.expires;
    expect(await other.list()).toEqual([]);
    await expect(other.inspect()).rejects.toMatchObject({ code: "not_found" });
    await sweep(other.d);
    for (const table of ["files_tree_batch", "files_tree_slot"])
      expect(other.raw.prepare("SELECT count(*) n FROM " + table).get()).toMatchObject({ n: 0 });
  });
  it("isolates sessions, users and workspaces, binds the original destination and guards entry bounds", async () => {
    const { d, owner, member, later, input, send, home, drop, check, dir, file, list, inspect, usageRow } = await setup();
    expect(await list(member)).toEqual([]);
    expect(await list({ ...owner, orgId: "another" })).toEqual([]);
    for (const actor of [member, { ...owner, orgId: "another" }, { ...owner, filesSession: undefined } as unknown as Person]) {
      await expect(send(actor, check)).rejects.toMatchObject({ code: "not_found" });
    }
    await expect(send(owner, { ...check, fingerprint: await sha256Hex("other") })).rejects.toMatchObject(stale);
    await expect(send(later, input)).rejects.toMatchObject(stale);
    await expect(dir(later, drop)).rejects.toMatchObject(stale);
    await expect(dir(owner, drop, 0, home.id, "Other")).rejects.toMatchObject(stale);
    const root = await dir(owner, drop);
    await expect(dir(owner, drop, 2, root.id)).rejects.toMatchObject(stale);
    await expect(file(owner, drop, 3, root.id)).rejects.toMatchObject(stale);
    await expect(file(owner, drop, 1, home.id)).rejects.toMatchObject(stale);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await share(d, owner, home.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await expect(inspect()).rejects.toMatchObject(stale);
    await expect(file(owner, drop, 1, root.id)).rejects.toMatchObject(stale);
  });
});
