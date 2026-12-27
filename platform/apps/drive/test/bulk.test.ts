import { describe, expect, it } from "vitest";
import { buildCompensatingCall, changedFields, DRIVE_BULK_MAX_ITEMS, DRIVE_BULK_PLAN_SECONDS, DRIVE_TOOLS, writtenFields } from "@admetos/contracts";
import { applyBulkPlan, createFolder, DriveError, getBulkPlan, getFile, moveFile, planBulk, purge, renameFile, restore, share, sweep, trash, writeFile, type Drive, type Principal } from "../src/drive.js";
import { ADA, agent, BOB, CAROL, http, person, text, world } from "./harness.js";

async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (err) {
    if (err instanceof DriveError) return err.code;
    throw err;
  }
  return "none";
}

async function three(d: Drive, p: Principal = person(ADA)) {
  const files = [];
  for (const n of ["a.txt", "b.txt", "c.txt"]) files.push(await writeFile(d, p, { name: n, bytes: text(n) }));
  return files;
}

const folderOf = async (d: Drive, id: string) => (await getFile(d, person(ADA, "admin"), id)).file.folderId;

describe("bulk plans", () => {
  it("move exactly the files planned, one event and one audit row each, and nothing else", async () => {
    const w = world();
    const [a, b, c] = await three(w.drive);
    const dest = await createFolder(w.drive, person(ADA), { parentId: null, name: "Archive" });
    await moveFile(w.drive, person(ADA), c!.id, dest.id);
    const plan = await planBulk(w.drive, person(ADA), { op: "move", files: [a!.id, b!.id, c!.id, "fil_doesnotexist000001"], folderId: dest.id });
    expect(plan).toMatchObject({ op: "move", count: 2, unchanged: [{ file: c!.id, reason: "already_there" }], refused: [{ file: "fil_doesnotexist000001", reason: "not_found" }] });
    expect(plan.items.map((i) => [i.file, i.from, i.to])).toEqual([
      [a!.id, null, dest.id],
      [b!.id, null, dest.id],
    ]);
    // Planning changes nothing.
    expect(await folderOf(w.drive, a!.id)).toBeNull();
    const later = await writeFile(w.drive, person(ADA), { name: "d.txt", bytes: text("d") });
    const events = w.outbox().length;
    const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: 2 });
    expect(done).toMatchObject({ applied: [a!.id, b!.id], skipped: [], undo: { count: 2 } });
    expect(await folderOf(w.drive, a!.id)).toBe(dest.id);
    expect(await folderOf(w.drive, b!.id)).toBe(dest.id);
    expect(await folderOf(w.drive, later.id)).toBeNull();
    expect(w.outbox().slice(events).map((e) => [e.type, e.data.fileId, e.data.folderId])).toEqual([
      ["com.admetos.drive.file.moved", a!.id, dest.id],
      ["com.admetos.drive.file.moved", b!.id, dest.id],
    ]);
    expect(w.audit().filter((r) => r.action === "file.moved").map((r) => r.target)).toEqual([c!.id, a!.id, b!.id]);
  });

  it("skips a file renamed, moved or trashed after the plan, and changes the rest", async () => {
    const w = world();
    const [a, b, c] = await three(w.drive);
    const d4 = await writeFile(w.drive, person(ADA), { name: "d.txt", bytes: text("d") });
    const dest = await createFolder(w.drive, person(ADA), { parentId: null, name: "Archive" });
    const other = await createFolder(w.drive, person(ADA), { parentId: null, name: "Other" });
    const plan = await planBulk(w.drive, person(ADA), { op: "move", files: [a!.id, b!.id, c!.id, d4.id], folderId: dest.id });
    await renameFile(w.drive, person(BOB), a!.id, "renamed.txt");
    await moveFile(w.drive, person(BOB), b!.id, other.id);
    await trash(w.drive, person(BOB), c!.id);
    const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: 4 });
    expect(done.applied).toEqual([d4.id]);
    expect(done.skipped).toEqual([
      { file: a!.id, reason: "changed" },
      { file: b!.id, reason: "changed" },
      { file: c!.id, reason: "changed" },
    ]);
    expect(await folderOf(w.drive, a!.id)).toBeNull();
    expect(await folderOf(w.drive, b!.id)).toBe(other.id);
    expect(w.audit().filter((r) => r.action === "file.moved").map((r) => r.target)).toEqual([b!.id, d4.id]);
  });

  it("skips a move whose folder went to the trash after the plan", async () => {
    const w = world();
    const [a] = await three(w.drive);
    const dest = await createFolder(w.drive, person(ADA), { parentId: null, name: "Archive" });
    const plan = await planBulk(w.drive, person(ADA), { op: "move", files: [a!.id], folderId: dest.id });
    await trash(w.drive, person(BOB), dest.id);
    expect((await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: 1 })).skipped).toEqual([{ file: a!.id, reason: "changed" }]);
    expect(await folderOf(w.drive, a!.id)).toBeNull();
  });

  it("is applied only by whoever made it, with its digest and count, before it expires", async () => {
    const w = world();
    const [a] = await three(w.drive);
    const plan = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id] });
    const args = { plan: plan.plan, digest: plan.digest, count: 1 };
    expect(await refusal(applyBulkPlan(w.drive, person(BOB, "owner"), args))).toBe("not_found");
    expect(await refusal(applyBulkPlan(w.drive, agent(), args))).toBe("not_found");
    expect(await refusal(applyBulkPlan(w.drive, person(ADA), { ...args, digest: "0".repeat(64) }))).toBe("conflict");
    expect(await refusal(applyBulkPlan(w.drive, person(ADA), { ...args, count: 2 }))).toBe("conflict");
    w.clock.t += DRIVE_BULK_PLAN_SECONDS * 1000;
    expect(await refusal(applyBulkPlan(w.drive, person(ADA), args))).toBe("conflict");
    expect((await getFile(w.drive, person(ADA), a!.id)).file.trashedAt).toBeNull();
    expect((await getBulkPlan(w.drive, person(ADA), plan.plan)).state).toBe("expired");
  });

  it("does nothing the second time it is applied", async () => {
    const w = world();
    const [a, b] = await three(w.drive);
    const plan = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id, b!.id] });
    const args = { plan: plan.plan, digest: plan.digest, count: 2 };
    const first = await applyBulkPlan(w.drive, person(ADA), args);
    await restore(w.drive, person(ADA), a!.id);
    const events = w.outbox().length;
    const audits = w.audit().length;
    expect(await applyBulkPlan(w.drive, person(ADA), args)).toEqual(first);
    expect(w.outbox()).toHaveLength(events);
    expect(w.audit()).toHaveLength(audits);
    expect((await getFile(w.drive, person(ADA), a!.id)).file.trashedAt).toBeNull();
  });

  it(`refuses more than ${DRIVE_BULK_MAX_ITEMS} files, an empty plan, and a folder outside a move`, async () => {
    const w = world();
    const many = Array.from({ length: DRIVE_BULK_MAX_ITEMS + 1 }, (_, i) => `fil_${String(i).padStart(20, "0")}`);
    expect(await refusal(planBulk(w.drive, person(ADA), { op: "trash", files: many }))).toBe("invalid");
    expect(await refusal(planBulk(w.drive, person(ADA), { op: "trash", files: [] }))).toBe("invalid");
    expect(await refusal(planBulk(w.drive, person(ADA), { op: "trash", files: [many[0]!], folderId: null }))).toBe("invalid");
    expect(await refusal(planBulk(w.drive, person(ADA), { op: "move", files: [many[0]!] }))).toBe("invalid");
    const h = await http(w);
    const urns = many.map((id) => `urn:admetos:drive:file:${id}`);
    expect(await h.tool(await h.agentToken(), "plan_bulk", { op: "trash", files: urns })).toMatchObject({ isError: true, structuredContent: { error: "invalid" } });
  });

  it("checks each file as the single tool does: an agent trashes in the workspace space and never reaches a private one", async () => {
    const w = world();
    const mine = await writeFile(w.drive, person(ADA), { name: "w.txt", bytes: text("w") });
    const priv = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "p.txt", bytes: text("p") });
    const plan = await planBulk(w.drive, agent(), { op: "trash", files: [mine.id, priv.id] });
    expect(plan).toMatchObject({ count: 1, refused: [{ file: priv.id, reason: "not_found" }] });
    expect((await applyBulkPlan(w.drive, agent(), { plan: plan.plan, digest: plan.digest, count: 1 })).applied).toEqual([mine.id]);
    expect(await refusal(purge(w.drive, agent(), mine.id))).toBe("forbidden");
    expect(await refusal(planBulk(w.drive, agent(undefined, undefined, ["drive:read"]), { op: "trash", files: [mine.id] }))).toBe("forbidden");
  });

  it("answers a plan that puts every file back, and that plan skips a file changed since", async () => {
    const w = world();
    const [a, b] = await three(w.drive);
    const from = await createFolder(w.drive, person(ADA), { parentId: null, name: "Inbox" });
    const dest = await createFolder(w.drive, person(ADA), { parentId: null, name: "Archive" });
    await moveFile(w.drive, person(ADA), a!.id, from.id);
    const plan = await planBulk(w.drive, person(ADA), { op: "move", files: [a!.id, b!.id], folderId: dest.id });
    const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: 2 });
    w.clock.t += 1000;
    await renameFile(w.drive, person(BOB), b!.id, "edited.txt");
    // Long after the plan's own window: the plan that takes it back lives as long as the undo journal.
    w.clock.t += 24 * 3600_000;
    await sweep(w.drive);
    expect((await getBulkPlan(w.drive, person(ADA), plan.plan)).applied).toEqual([a!.id, b!.id]);
    const back = await applyBulkPlan(w.drive, person(ADA), done.undo);
    expect(back).toMatchObject({ op: "move", applied: [a!.id], skipped: [{ file: b!.id, reason: "changed" }] });
    expect(await folderOf(w.drive, a!.id)).toBe(from.id);
    expect(await folderOf(w.drive, b!.id)).toBe(dest.id);

    const t = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id, b!.id] });
    const trashed = await applyBulkPlan(w.drive, person(ADA), { plan: t.plan, digest: t.digest, count: 2 });
    expect(await applyBulkPlan(w.drive, person(ADA), trashed.undo)).toMatchObject({ op: "restore", applied: [a!.id, b!.id] });
    expect((await getFile(w.drive, person(ADA), a!.id)).file).toMatchObject({ trashedAt: null, folderId: from.id });
  });

  it("forgets plans past their time", async () => {
    const w = world();
    const [a] = await three(w.drive);
    const plan = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id] });
    w.clock.t += DRIVE_BULK_PLAN_SECONDS * 1000;
    await sweep(w.drive);
    expect(await refusal(getBulkPlan(w.drive, person(ADA), plan.plan))).toBe("not_found");
  });
});

describe("bulk plans over MCP", () => {
  it("plans, applies, reads back and takes back through the declared inverse", async () => {
    const w = world();
    const h = await http(w);
    const token = await h.agentToken();
    const made = [];
    for (const n of ["one", "two"]) made.push((await h.tool(token, "create_file", { name: `${n}.txt`, text: n, idempotencyKey: `bulk-${n}-0001` })).structuredContent.urn as string);
    const plan = (await h.tool(token, "plan_bulk", { op: "trash", files: made })).structuredContent;
    expect(plan).toMatchObject({ op: "trash", count: 2, refused: [], unchanged: [] });
    expect((plan.items as { file: string; name: string }[]).map((i) => [i.file, i.name])).toEqual([
      [made[0], "one.txt"],
      [made[1], "two.txt"],
    ]);
    const args = { plan: plan.plan, digest: plan.digest, count: plan.count };
    const result = (await h.tool(token, "apply_bulk_plan", args)).structuredContent;
    expect(result).toMatchObject({ applied: made, skipped: [] });

    const declared = DRIVE_TOOLS.find((t) => t.name === "apply_bulk_plan")!;
    const call = { arguments: args, result };
    const reader = buildCompensatingCall(declared.observe!, call);
    if (!reader.ok) throw new Error(reader.unresolved);
    const read = await h.tool(token, reader.call.tool, reader.call.arguments);
    expect(changedFields(writtenFields(declared.observe!, call), read.structuredContent, (f, now) => JSON.stringify(f.value) === JSON.stringify(now))).toEqual([]);
    const inverse = buildCompensatingCall(declared.compensation as never, call);
    if (!inverse.ok) throw new Error(inverse.unresolved);
    expect((await h.tool(token, inverse.call.tool, inverse.call.arguments)).structuredContent).toMatchObject({ op: "restore", applied: made });
    expect((await h.tool(token, "get_file", { file: made[0] })).structuredContent.trashed).toBe(false);

    // Another agent cannot see or apply the plan.
    const other = await h.agentToken({ id: "agt_second01", name: "Second" });
    expect(await h.tool(other, "get_bulk_plan", { plan: plan.plan })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
  });

  it("requires write access for persisted plans and counts files at application", () => {
    for (const name of ["plan_bulk", "plan_copy"]) {
      expect(DRIVE_TOOLS.find(t => t.name === name)).toMatchObject({ effect: "write", access: { scopes: ["drive:write"] }, output: "untrusted" });
    }
    expect(DRIVE_TOOLS.find((t) => t.name === "apply_bulk_plan")).toMatchObject({ effect: "write", cardinality: { records: { argument: "count", max: DRIVE_BULK_MAX_ITEMS } } });
  });
});

describe("purging the last copy", () => {
  it("says whether another file the caller can see still holds the same bytes", async () => {
    const w = world();
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("same bytes") });
    const b = await writeFile(w.drive, person(ADA), { name: "b.txt", bytes: text("same bytes") });
    await trash(w.drive, person(ADA), a.id);
    expect(await purge(w.drive, person(ADA), a.id)).toEqual({ lastCopy: false });
    await trash(w.drive, person(ADA), b.id);
    expect(await purge(w.drive, person(ADA), b.id)).toEqual({ lastCopy: true });
  });

  it("does not count a copy in a space the caller cannot see, so it reveals nothing about it", async () => {
    const w = world();
    await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "p.txt", bytes: text("secret plan") });
    const a = await writeFile(w.drive, person(ADA), { name: "a.txt", bytes: text("secret plan") });
    await trash(w.drive, person(ADA), a.id);
    expect(await purge(w.drive, person(ADA), a.id)).toEqual({ lastCopy: true });
  });
});

describe("bulk plans that stop halfway", () => {
  it("record each change with its outcome, and a resume by the maker finishes the rest exactly once", async () => {
    const w = world();
    const [a, b, c] = await three(w.drive);
    const plan = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id, b!.id, c!.id] });
    const args = { plan: plan.plan, digest: plan.digest, count: 3 };
    // The Worker stops while the second file's change is on its way: that batch never reaches the database.
    const db = w.drive.db;
    let items = 0;
    w.drive.db = {
      prepare: (q: string) => db.prepare(q),
      batch: async (stmts: D1PreparedStatement[]) => {
        if (stmts.some((st) => /UPDATE file SET trashed_at/.test((st as unknown as { sql: string }).sql)) && ++items === 2) throw new Error("worker stopped");
        return db.batch(stmts);
      },
    } as unknown as D1Database;
    await expect(applyBulkPlan(w.drive, person(ADA), args)).rejects.toThrow("worker stopped");
    w.drive.db = db;
    expect((await getFile(w.drive, person(ADA), a!.id)).file.trashedAt).not.toBeNull();
    expect((await getFile(w.drive, person(ADA), b!.id)).file.trashedAt).toBeNull();
    // Still held by the apply that stopped, until its lease runs out; then its maker resumes it, even past the plan's window.
    expect(await refusal(applyBulkPlan(w.drive, person(ADA), args))).toBe("conflict");
    expect(await refusal(applyBulkPlan(w.drive, person(BOB), args))).toBe("not_found");
    w.clock.t += DRIVE_BULK_PLAN_SECONDS * 1000;
    const done = await applyBulkPlan(w.drive, person(ADA), args);
    expect(done).toMatchObject({ applied: [a!.id, b!.id, c!.id], skipped: [], undo: { count: 3 } });
    expect(w.outbox().filter((e) => e.type === "com.admetos.drive.file.trashed").map((e) => e.data.fileId)).toEqual([a!.id, b!.id, c!.id]);
    expect(w.audit().filter((r) => r.action === "file.trashed")).toHaveLength(3);
    expect(await applyBulkPlan(w.drive, person(ADA), args)).toEqual(done);
    expect((await applyBulkPlan(w.drive, person(ADA), done.undo)).applied).toEqual([a!.id, b!.id, c!.id]);
    for (const f of [a!, b!, c!]) expect((await getFile(w.drive, person(ADA), f.id)).file.trashedAt).toBeNull();
  });
});

describe("a file changed and changed back since", () => {
  it("is skipped by a plan and by an undo: a trash and restore round trip is still a change", async () => {
    const w = world();
    const [a, b] = await three(w.drive);
    const plan = await planBulk(w.drive, person(ADA), { op: "trash", files: [a!.id, b!.id] });
    await trash(w.drive, person(BOB), b!.id);
    await restore(w.drive, person(BOB), b!.id);
    const done = await applyBulkPlan(w.drive, person(ADA), { plan: plan.plan, digest: plan.digest, count: 2 });
    expect(done).toMatchObject({ applied: [a!.id], skipped: [{ file: b!.id, reason: "changed" }] });
    // Bob restores the file the plan trashed, then trashes it again himself: taking the plan back must not undo his decision.
    await restore(w.drive, person(BOB), a!.id);
    await trash(w.drive, person(BOB), a!.id);
    expect(await applyBulkPlan(w.drive, person(ADA), done.undo)).toMatchObject({ applied: [], skipped: [{ file: a!.id, reason: "changed" }] });
    expect((await getFile(w.drive, person(ADA), a!.id)).file.trashedAt).not.toBeNull();
  });
});

describe("bulk plans allow what the single tools allow, and nothing else", () => {
  type Single = (d: Drive, p: Principal, id: string) => Promise<unknown>;
  async function both(w: ReturnType<typeof world>, p: Principal, ids: [string, string], single: Single, bulk: { op: "move" | "trash" | "restore"; folderId?: string | null }): Promise<[boolean, boolean]> {
    const one = await single(w.drive, p, ids[0]).then(
      () => true,
      (err: unknown) => (err instanceof DriveError ? false : Promise.reject(err)),
    );
    let many = false;
    try {
      const plan = await planBulk(w.drive, p, { op: bulk.op, files: [ids[1]], ...(bulk.folderId !== undefined ? { folderId: bulk.folderId } : {}) });
      many = plan.count === 1 && (await applyBulkPlan(w.drive, p, { plan: plan.plan, digest: plan.digest, count: 1 })).applied.length === 1;
    } catch (err) {
      if (!(err instanceof DriveError)) throw err;
    }
    return [one, many];
  }

  it("for a person with an editor share on files in someone's private folder, and one with a viewer share", async () => {
    const w = world();
    const bob = person(BOB);
    const folder = await createFolder(w.drive, bob, { space: { kind: "private", userId: BOB }, parentId: null, name: "Mine" });
    const files: string[] = [];
    for (let i = 0; i < 4; i++) {
      const f = await writeFile(w.drive, bob, { folderId: folder.id, name: `f${i}.txt`, bytes: text(`f${i}`) });
      await share(w.drive, bob, f.id, { grantee: { kind: "person", userId: CAROL }, role: i < 2 ? "editor" : "viewer" });
      files.push(f.id);
    }
    const carol = person(CAROL);
    const edit = [files[0]!, files[1]!] as [string, string];
    const view = [files[2]!, files[3]!] as [string, string];
    // Trash and restore need an editor on the file; a restore keeps the file in its folder without asking about the folder.
    expect(await both(w, carol, edit, trash, { op: "trash" })).toEqual([true, true]);
    expect(await both(w, carol, edit, restore, { op: "restore" })).toEqual([true, true]);
    expect((await getFile(w.drive, bob, files[1]!)).file.folderId).toBe(folder.id);
    expect(await both(w, carol, view, trash, { op: "trash" })).toEqual([false, false]);
    // A move needs an editor on the folder it goes to: the root of Bob's space is not Carol's.
    expect(await both(w, carol, edit, (d, p, id) => moveFile(d, p, id, folder.id), { op: "move", folderId: folder.id })).toEqual([false, false]);
    expect(await both(w, bob, edit, (d, p, id) => moveFile(d, p, id, null), { op: "move", folderId: null })).toEqual([true, true]);
    expect(await both(w, carol, view, (d, p, id) => moveFile(d, p, id, null), { op: "move", folderId: null })).toEqual([false, false]);
    await trash(w.drive, bob, view[0]);
    await trash(w.drive, bob, view[1]);
    expect(await both(w, carol, view, restore, { op: "restore" })).toEqual([false, false]);
  });
});

describe("taking a bulk change back", () => {
  it("puts a file restored out of a trashed folder back under that folder, so restoring the folder brings it back", async () => {
    const w = world();
    const ada = person(ADA);
    const folder = await createFolder(w.drive, ada, { parentId: null, name: "Old" });
    const f = await writeFile(w.drive, ada, { folderId: folder.id, name: "f.txt", bytes: text("f") });
    await trash(w.drive, ada, folder.id);
    const plan = await planBulk(w.drive, ada, { op: "restore", files: [f.id] });
    const done = await applyBulkPlan(w.drive, ada, { plan: plan.plan, digest: plan.digest, count: 1 });
    expect((await getFile(w.drive, ada, f.id)).file).toMatchObject({ trashedAt: null, folderId: null });
    expect((await applyBulkPlan(w.drive, ada, done.undo)).applied).toEqual([f.id]);
    expect((await getFile(w.drive, ada, f.id)).file).toMatchObject({ folderId: folder.id });
    expect((await getFile(w.drive, ada, f.id)).file.trashedAt).not.toBeNull();
    await restore(w.drive, ada, folder.id);
    expect((await getFile(w.drive, ada, f.id)).file).toMatchObject({ trashedAt: null, folderId: folder.id });
  });

  it("writes back the whole state for each kind: a move, a trash and a restore, and an undo of an undo", async () => {
    const w = world();
    const ada = person(ADA);
    const from = await createFolder(w.drive, ada, { parentId: null, name: "From" });
    const dest = await createFolder(w.drive, ada, { parentId: null, name: "Dest" });
    const f = await writeFile(w.drive, ada, { folderId: from.id, name: "f.txt", bytes: text("f") });
    const before = (await getFile(w.drive, ada, f.id)).file;
    const pick = (x: typeof before) => ({ folderId: x.folderId, trashedAt: x.trashedAt });
    const m = await planBulk(w.drive, ada, { op: "move", files: [f.id], folderId: dest.id });
    const moved = await applyBulkPlan(w.drive, ada, { plan: m.plan, digest: m.digest, count: 1 });
    const back = await applyBulkPlan(w.drive, ada, moved.undo);
    expect(pick((await getFile(w.drive, ada, f.id)).file)).toEqual(pick(before));
    expect((await applyBulkPlan(w.drive, ada, back.undo)).applied).toEqual([f.id]);
    expect((await getFile(w.drive, ada, f.id)).file.folderId).toBe(dest.id);
    const t = await planBulk(w.drive, ada, { op: "trash", files: [f.id] });
    const trashed = await applyBulkPlan(w.drive, ada, { plan: t.plan, digest: t.digest, count: 1 });
    await applyBulkPlan(w.drive, ada, trashed.undo);
    expect((await getFile(w.drive, ada, f.id)).file).toMatchObject({ folderId: dest.id, trashedAt: null });
  });
});

