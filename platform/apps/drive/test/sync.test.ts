import { describe, it, expect } from "vitest";
import type { FolderSyncCommand, FolderSyncReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { startUpload, completeUpload, putPart, renameFolder, share } from "../src/drive.js";
import { createFolder, moveFile, renameFile, writeFile, sweep, trash, purge } from "../src/drive.js";
import { sha256Hex } from "../src/util.js";
import { ADA, BOB, ORG, world, text, person } from "./harness.js";
async function setup() {
  const w = world(),
    d = w.drive;
  const p = { ...person(ADA, "owner"), filesSession: "x".repeat(43) },
    space = { kind: "workspace" as const };
  const { id: root } = await createFolder(d, p, { name: "Mirror", space, parentId: null });
  const { id: child } = await createFolder(d, p, { parentId: root, name: "Orders", space });
  const name = "ÉCOLE.txt";
  const file = await writeFile(d, p, { space, folderId: child, name, bytes: text("source") });
  const identity = { root, actor: { person: ADA, workspace: ORG } };
  const run = async <C extends FolderSyncCommand>(input: C, who = p): Promise<FolderSyncReplies[C["op"]]> =>
    (await command(d, who, input)) as FolderSyncReplies[C["op"]];
  const link = await run({ op: "pairFolder", ...identity, label: "Home computer" });
  const guard = { ...identity, pair: link.id, revision: link.revision };
  const inspect = { op: "syncCheck" as const, ...guard };
  const ref = { id: file.id, version: file.versionId, path: await sha256Hex("orders/école.txt") };
  const compare = { op: "syncFiles" as const, ...guard, record: false, files: [ref] };
  return { w, d, p, root, child, file, run, guard, identity, inspect, ref, compare };
}
describe("Explicit folder sync", () => {
  it.each(["pause", "move", "policy", "sharing", "bytes", "collision", "ok"])(
    "rechecks sync publication and releases space on %s",
    async (change) => {
      const { d, p, w, run, guard, inspect, root, child } = await setup();
      const scope = (await run(inspect)).scope;
      const sync = { ...guard, scope, hash: await sha256Hex("original"), path: await sha256Hex("orders/local.txt") };
      const input = { name: "Local.txt", folderId: child, bytes: 8, sync };
      const t = await startUpload(d, p, input);
      await putPart(d, t.uploadId, t.token, 1, text(change === "bytes" ? "modified" : "original"));
      if (change === "pause") await run({ ...guard, op: "syncState", change: "pause" });
      if (change === "move") await renameFolder(d, p, child, "Changed");
      if (change === "sharing")
        await share(d, p, root, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(d.now() + 100000).toISOString() });
      if (change === "policy")
        await command(d, p, { op: "devicePolicy", actor: guard.actor, revision: 0, exports: "all", offline: "none", transfers: false });
      if (change === "collision") await writeFile(d, p, { folderId: child, name: "local.txt", bytes: text("someone else") });
      const done = completeUpload(d, t.uploadId, t.token);
      if (change === "ok") expect((await done).name).toBe("Local.txt");
      else await expect(done).rejects.toMatchObject({ code: "conflict" });
      expect(w.raw.prepare("SELECT reserved_bytes FROM org_usage WHERE org_id=?").get(ORG)).toMatchObject({ reserved_bytes: 0 });
      expect(w.raw.prepare("SELECT sync_review,status FROM upload WHERE id=?").get(t.uploadId)).toMatchObject({
        sync_review: null,
        status: change === "ok" ? "completed" : "aborted",
      });
      expect(w.raw.prepare("SELECT name FROM file WHERE name='Local.txt'").all()).toHaveLength(change === "ok" ? 1 : 0);
    },
  );
  it("persists only mapped cloud paths and compares a later revision", async () => {
    const { w, d, p, run, guard, inspect, file, ref, compare } = await setup();
    expect((await run(inspect)).paths).toEqual([]);
    expect((await run(compare))[file.id]).toEqual({ hash: file.sha256, locked: false });
    await run({ ...compare, record: true });
    expect((await run(inspect)).paths).toEqual([ref.path]);
    expect(JSON.stringify(w.raw.prepare("select * from files_sync_point").all())).not.toContain(file.name);
    const next = await writeFile(d, p, { name: file.name, bytes: text("new source"), replaceFileId: file.id });
    expect(await run(compare)).toEqual({});
    await expect(run({ ...compare, record: true })).rejects.toThrow();
    expect((await run({ ...compare, files: [{ ...ref, version: next.versionId }] }))[file.id]).toEqual({
      hash: next.sha256,
      base: { version: file.versionId, hash: file.sha256 },
      locked: false,
    });
    const result = await run({ op: "syncComplete", ...guard, up: 1, down: 0 });
    expect(result.lastRun).toBeTruthy();
    await expect(run(inspect)).rejects.toThrow();
    expect((await run({ ...inspect, revision: result.revision })).paths).toHaveLength(1);
  });
  it("requires the same account, current folder, exact path and live policy even to compare", async () => {
    const { d, p, run, root, ref, inspect, compare } = await setup();
    await expect(
      run({ ...inspect, actor: { person: BOB, workspace: ORG } }, { ...person(BOB), filesSession: "y".repeat(43) }),
    ).rejects.toThrow();
    await expect(run({ ...inspect, actor: { person: BOB, workspace: ORG } })).rejects.toThrow();
    expect(await run({ ...compare, files: [{ ...ref, path: "a".repeat(64) }] })).toEqual({});
    await command(d, p, { op: "delivery", id: ref.id, set: { scope: "readers", actions: ["offline"], revision: 0 } });
    await command(d, p, { op: "createRule", mode: "block", name: "No transfers", actions: ["offline"] });
    await expect(run(inspect)).rejects.toThrow();
    await run({ ...inspect, op: "syncState", change: "forget" });
    expect(root).toMatch(/^fld_/);
  });
  it("does not expose data that moved out, changed name or left an authorized subtree", async () => {
    const { d, p, run, ref, compare, file } = await setup();
    await run({ ...compare, record: true });
    await renameFile(d, p, file.id, "New.txt");
    expect(await run(compare)).toEqual({});
    await moveFile(d, p, file.id, null);
    expect(await run({ ...compare, files: [{ ...ref, path: await sha256Hex("new.txt") }] })).toEqual({});
  });
  it("pauses all tabs until reviewed and drops checkpoint state on disconnect or expiration", async () => {
    const { w, d, run, guard, identity, inspect, compare } = await setup();
    await run({ ...compare, record: true });
    const state = { op: "syncState" as const, ...guard };
    const stopped = (await run({ ...state, change: "alert", reason: "missing" })).current!;
    expect(stopped.state).toBe("alert");
    await expect(run(inspect)).rejects.toThrow();
    await expect(run({ ...compare, revision: stopped.revision, record: true })).rejects.toThrow();
    const resumed = (await run({ ...state, revision: stopped.revision, change: "resume" })).current!;
    expect(resumed.state).toBe("active");
    await run({ ...state, revision: resumed.revision, change: "forget" });
    expect(w.raw.prepare("SELECT * FROM files_sync_point").all()).toEqual([]);
    await run({ op: "pairFolder", ...identity, label: "Personal computer" });
    w.clock.t += 91 * 86400000;
    await sweep(d);
    expect((await run({ op: "syncPairs", ...identity })).pairs).toEqual([]);
  });
  it("drops version metadata on permanent deletion and clears sessions on departure", async () => {
    const { w, d, p, run, file, compare, inspect } = await setup();
    await run({ ...compare, record: true });
    await trash(d, p, file.id);
    await purge(d, p, file.id);
    expect(w.raw.prepare("SELECT * FROM files_sync_point").get()).toMatchObject({ file_id: null, digest: null, version: null });
    expect((await run(inspect)).paths.length).toBe(1);
    w.raw.prepare("INSERT INTO departed VALUES(?,?,?)").run(ORG, ADA, w.clock.t);
    expect(w.raw.prepare("SELECT * FROM files_sync_pair").all()).toHaveLength(0);
    expect(w.raw.prepare("SELECT * FROM files_sync_point").all()).toHaveLength(0);
  });
});
