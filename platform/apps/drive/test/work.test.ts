import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileRoomId } from "@admetos/collab/files";
import { fileWork, taskCandidates } from "../../collab/src/file-work.js";
import { writeFile, share, unshare, trash } from "../src/drive.js";
import { ADA, BOB, ORG, person, text, world } from "./harness.js";

const editor = { userId: ADA, orgId: ORG, role: "owner" as const, personal: false };
const recipient = { ...editor, userId: BOB, role: "member" as const };
async function testWork() {
  const w = world();
  for (const n of ["0001_collab", "0002_file_work"])
    w.raw.exec(readFileSync(new URL("../../../packages/collab/migrations/" + n + ".sql", import.meta.url), "utf8"));
  const env = { COLLAB_DB: w.drive.db, DRIVE: w.service };
  const a = person(ADA);
  const f = await writeFile(w.drive, a, { name: "Proof.txt", bytes: text("note"), space: { kind: "private", userId: ADA } });
  const room = fileRoomId(f.id);
  function thread(i = 0) {
    const id = "th_" + String(i).padStart(20, "0");
    w.raw.prepare("INSERT INTO collab_threads VALUES(?,?,?,?,?)").run(ORG, id, room, i, JSON.stringify({ resolved: false }));
    w.raw
      .prepare("INSERT INTO collab_comments VALUES(?,?,?,?,?,?)")
      .run(ORG, "cm_" + id, room, id, i, JSON.stringify({ body: "Review this #" + i }));
    return { op: "assignTask" as const, id: f.id, assignee: BOB, day: "2026-01-05", thread: id, revision: null };
  }
  const grant = () => share(w.drive, a, f.id, { role: "commenter", grantee: { kind: "person", userId: BOB } });
  const list = (cursor?: string) => fileWork(env, recipient, { op: "taskList", view: "open", cursor });
  return { ...w, env, a, f, thread, grant, list };
}
describe("Comment assignments on the Collab and Files bindings", () => {
  it("checks an active real commentator, a verified assignee, scope and concurrent grants", async () => {
    const { env, drive, a, grant, thread, list, raw } = await testWork();
    const req = thread();
    const start = () => fileWork(env, editor, req, "member");
    expect(await start()).toMatchObject({ ok: false, code: "forbidden" });
    const { shareId } = await grant();
    expect(await fileWork(env, editor, req)).toMatchObject({ ok: false });
    expect(await fileWork(env, recipient, req, "member")).toMatchObject({ ok: false, code: "forbidden" });
    const results = await Promise.all([start(), start()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await list()).toMatchObject({
      value: { items: [{ excerpt: "Review this #0", resolved: false, editable: false, canComment: true }] },
    });
    raw.prepare("UPDATE collab_threads SET body=json_set(body,'$.resolved',1)").run();
    expect(await list()).toEqual({ ok: true, value: { items: [] } });
    expect(await taskCandidates(env, recipient, "done")).toEqual({ ok: true, value: [req.id] });
    await unshare(drive, a, shareId);
    expect(await fileWork(env, recipient, { op: "taskList", view: "done" })).toEqual({ ok: true, value: { items: [] } });
    expect(await env.DRIVE.library(recipient, { view: "search", filters: { tasks: "done" }, taskCandidates: [req.id] })).toMatchObject({
      value: { files: [] },
    });
    await grant();
    await trash(drive, a, req.id);
    expect(await fileWork(env, recipient, { op: "taskList", view: "done" })).toEqual({ ok: true, value: { items: [] } });
  });
  it("paginates equal due dates and removes deleted comment bodies", async () => {
    const { env, grant, thread, list, raw, f } = await testWork();
    await grant();
    for (let i = 0; i < 26; i++) expect((await fileWork(env, editor, thread(i), "member")).ok).toBe(true);
    const first = await list();
    if (!first.ok || !first.value || !("items" in first.value)) throw Error();
    expect(first.value.items).toHaveLength(24);
    expect(first.value.cursor).toBeDefined();
    const rest = await list(first.value.cursor);
    if (!rest.ok || !rest.value || !("items" in rest.value)) throw Error();
    expect(rest.value.items).toHaveLength(2);
    expect(new Set([...first.value.items, ...rest.value.items].map((a) => a.thread)).size).toBe(26);
    expect(await taskCandidates(env, recipient, "overdue")).toEqual({ ok: true, value: [f.id] });
    raw.exec("UPDATE collab_comments SET body=json_set(body,'$.deletedAt',1)");
    expect(await list()).toEqual({ ok: true, value: { items: [] } });
    expect(await taskCandidates(env, recipient, "overdue")).toEqual({ ok: true, value: [] });
  });
});
