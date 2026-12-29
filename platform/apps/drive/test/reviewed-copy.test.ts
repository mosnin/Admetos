import { describe, expect, it } from "vitest";
import { applyBulkPlan, createFolder, getFolder, planCopy, share, writeFile, type Principal } from "../src/drive.js";
import { reviewDrop } from "../src/drop.js";
import type { Person } from "../src/guest.js";
import { ADA, BOB, person, text, world } from "./harness.js";

const actor = { ...person(ADA, "owner"), filesSession: "browser one" } as Person;
const space = { kind: "private" as const, userId: ADA };

async function fixture() {
  const w = world(),
    d = w.drive;
  const folder = (name: string, parentId: string | null = null) => createFolder(d, actor, { space, parentId, name });
  const from = await folder("Brief"),
    child = await folder("Photos", from.id);
  await writeFile(d, actor, { space, name: "Title.txt", folderId: from.id, bytes: text("Brief title") });
  await writeFile(d, actor, { space, name: "Caption.txt", folderId: child.id, bytes: text("Private locations") });
  const to = await folder("Inbox");
  const { approval } = await reviewDrop(d, actor, { op: "reviewDrop", space: "private", folder: to.id });
  const plan = async (p: Principal = actor) => planCopy(d, p, { folderId: from.id, into: { space, folderId: to.id, drop: approval } });
  const expose = (id: string) => share(d, actor, id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
  return { ...w, d, to, plan, expose };
}
describe("reviewed folder copy", () => {
  it("checks all new folders against a single audience and keeps the existing undo", async () => {
    const { d, to, plan } = await fixture();
    const result = await applyBulkPlan(d, actor, await plan());
    expect(result.skipped).toHaveLength(0);
    expect(result.applied).toHaveLength(4);
    expect((await getFolder(d, actor, to.id)).items).toBe(1);
    expect((await applyBulkPlan(d, actor, result.undo)).applied).toHaveLength(1);
    expect((await getFolder(d, actor, to.id)).items).toBe(0);
  });
  it("does not honor another session or new readers between review and copy", async () => {
    const { d, to, plan, expose } = await fixture();
    await expect(plan({ ...actor, filesSession: "browser two" })).rejects.toMatchObject({ code: "conflict" });
    const intent = await plan();
    await expose(to.id);
    await expect(plan()).rejects.toMatchObject({ code: "conflict" });
    const outcome = await applyBulkPlan(d, actor, intent);
    expect(outcome.applied).toHaveLength(0);
    expect(outcome.skipped).toHaveLength(4);
    expect((await getFolder(d, actor, to.id)).items).toBe(0);
  });
  it("detects a new reader on a freshly created branch and leaves that file out", async () => {
    const { d, raw, to, plan, expose } = await fixture();
    const intent = await plan();
    const batch = d.db.batch.bind(d.db);
    let changed = "";
    d.db.batch = (async (stmts: D1PreparedStatement[]) => {
      const result = await batch(stmts);
      if (!changed && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO folder"))) {
        const sub = raw
          .prepare("SELECT c.id FROM folder c JOIN folder f ON f.id=c.parent_id WHERE f.parent_id=? AND c.name='Photos'")
          .get(to.id) as { id: string } | undefined;
        if (sub) {
          changed = sub.id;
          await expose(changed);
        }
      }
      return result;
    }) as D1Database["batch"];
    const result = await applyBulkPlan(d, actor, intent);
    expect(changed).toBeTruthy();
    expect(result.applied).toHaveLength(3);
    expect(result.skipped).toHaveLength(1);
    expect((await getFolder(d, person(BOB), changed)).items).toBe(0);
  });
});
