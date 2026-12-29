import { describe, it, expect } from "vitest";
import type { MoveReceipt, RelocationReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { createFolder, getFile, getFolder, moveFile, renameFolder, share, writeFile, type Principal } from "../src/drive.js";
import { ADA, BOB, CAROL, person, text, world } from "./harness.js";

const p = { ...person(ADA, "owner"), filesSession: "session 1" } as Principal;
const conflict = { code: "conflict" };
const space = { kind: "private" as const, userId: ADA };

async function setup(kind: "file" | "folder") {
  const w = world(),
    d = w.drive;
  const create = (name: string, parentId: string | null = null) => createFolder(d, p, { space, name, parentId });
  const root = await create("Hidden upper level");
  const from = await create("From", root.id),
    to = await create("To", root.id);
  const item =
    kind === "file"
      ? await writeFile(d, p, { space, folderId: from.id, name: "Test.txt", bytes: text("First revision") })
      : await create("Test", from.id);
  const request = {
    op: "reviewMove" as const,
    id: item.id,
    name: item.name,
    version: "versionId" in item ? item.versionId : null,
    from: from.id,
    folder: to.id,
    space: "private",
  };
  const review = async (folder: string | null = to.id) => (await command(d, p, { ...request, folder })) as RelocationReplies["reviewMove"];
  const apply = async (receipt: MoveReceipt, actor = p) =>
    (await command(d, actor, { op: "applyMove", receipt })) as RelocationReplies["applyMove"];
  const read = async () =>
    kind === "file" ? (await getFile(d, p, item.id)).file.folderId : (await getFolder(d, p, item.id)).folder.parentId;
  const grant = (id: string, userId = BOB) => share(d, p, id, { grantee: { kind: "person", userId }, role: "viewer" });
  return { ...w, d, read, grant, create, from, to, item, request, review, apply, root };
}
for (const kind of ["file", "folder"] as const)
  describe("reviewed " + kind + " placement", () => {
    it("shows only changed kinds of grants and can undo the exact move once", async () => {
      const { grant, root, from, to, review, apply, read } = await setup(kind);
      await grant(root.id);
      await grant(from.id, CAROL);
      await grant(to.id);
      const r = await review();
      expect(r).toMatchObject({
        name: "To",
        add: [{ kind: "person", count: 1, role: "viewer" }],
        remove: [{ kind: "person", count: 1, role: "viewer" }],
      });
      for (const secret of [BOB, CAROL, "Hidden upper level", root.id]) expect(JSON.stringify(r)).not.toContain(secret);
      const result = await apply(r.receipt);
      expect(await read()).toBe(to.id);
      await expect(apply(r.receipt)).rejects.toMatchObject(conflict);
      expect(await apply(result.undo!)).toEqual({ moved: true });
      expect(await read()).toBe(from.id);
      await expect(apply(r.receipt)).rejects.toMatchObject(conflict);
      await expect(apply(result.undo!)).rejects.toMatchObject(conflict);
    });
    it("supports moving to the root and invalidates undo after new access", async () => {
      const { grant, from, review, apply, read } = await setup(kind);
      const plan = await review(null);
      expect(plan.name).toBeUndefined();
      const result = await apply(plan.receipt);
      expect(await read()).toBeNull();
      await grant(from.id);
      await expect(apply(result.undo!)).rejects.toMatchObject(conflict);
      expect(await read()).toBeNull();
    });
    it("checks login, destination, source and expiry", async () => {
      const { d, root, from, clock, request, apply, review, read } = await setup(kind);
      const { receipt } = await review();
      await expect(command(d, person(ADA, "owner"), request)).rejects.toMatchObject({ code: "forbidden" });
      await expect(apply(receipt, { ...p, filesSession: "different" } as Principal)).rejects.toMatchObject(conflict);
      await expect(apply({ ...receipt, folder: root.id })).rejects.toMatchObject(conflict);
      await expect(apply({ ...receipt, space: "workspace" })).rejects.toMatchObject(conflict);
      await renameFolder(d, p, root.id, "Updated location");
      await expect(apply(receipt)).rejects.toMatchObject(conflict);
      const fresh = await review();
      clock.t = fresh.receipt.expires;
      await expect(apply(fresh.receipt)).rejects.toMatchObject(conflict);
      expect(await read()).toBe(from.id);
    });
    it("rejects a new direct or inherited reader even when added just before the D1 write", async () => {
      const { d, raw, audit, outbox, grant, root, to, from, review, apply, read } = await setup(kind);
      const a = await review();
      await grant(to.id);
      await expect(apply(a.receipt)).rejects.toMatchObject(conflict);
      const b = await review();
      await grant(root.id, CAROL);
      await expect(apply(b.receipt)).rejects.toMatchObject(conflict);
      const c = await review();
      const trail = audit(),
        events = outbox();
      let changed = false;
      const batch = d.db.batch.bind(d.db);
      d.db.batch = (async (stmts: D1PreparedStatement[]) => {
        if (!changed && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("files_upload_guard"))) {
          changed = true;
          raw.prepare("UPDATE share SET role='editor' WHERE target_id=?").run(root.id);
        }
        return batch(stmts);
      }) as D1Database["batch"];
      await expect(apply(c.receipt)).rejects.toMatchObject(conflict);
      expect(changed).toBe(true);
      expect(await read()).toBe(from.id);
      expect(audit()).toEqual(trail);
      expect(outbox()).toEqual(events);
    });
  });
it("rejects stale file revisions even after the original parent has been restored", async () => {
  const { d, item, to, from, apply, review } = await setup("file");
  const r = await review();
  await moveFile(d, p, item.id, to.id);
  await moveFile(d, p, item.id, from.id);
  await expect(apply(r.receipt)).rejects.toMatchObject(conflict);
});
it("rejects a nested destination before changing anything", async () => {
  const { item, create, review } = await setup("folder");
  const child = await create("Nested", item.id);
  await expect(review(child.id)).rejects.toMatchObject({ code: "invalid" });
});
