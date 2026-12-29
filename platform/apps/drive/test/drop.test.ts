import { describe, it, expect } from "vitest";
import type { DropApproval, DropReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  completeUpload,
  createFolder,
  getFile,
  preflight,
  putPart,
  renameFolder,
  share,
  startUpload,
  writeFile,
  type Principal,
} from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, person, text, world } from "./harness.js";

function setup() {
  const w = world(),
    d = w.drive;
  const p = { ...person(ADA, "owner"), filesSession: "signed-session-1" } as Principal;
  const other = person(BOB);
  const space = { kind: "private" as const, userId: ADA };
  const review = async (folder: string | null = null, q = p, area = "workspace") =>
    (await command(d, q, { op: "reviewDrop", folder, space: area })) as DropReplies["reviewDrop"];
  const folder = async (parentId: string | null = null, drop?: DropApproval, name = "Family") =>
    createFolder(d, p, { name, parentId, space, ...(drop ? { drop } : {}) });
  const add = (id: string, userId = BOB) => share(d, p, id, { grantee: { kind: "person", userId }, role: "viewer" });
  const file = { name: "report.txt", bytes: 3 };
  const upload = async (drop: DropApproval, folderId: string | null = null, replace?: { id: string; versionId: string }) => {
    const t = await startUpload(d, p, {
      ...file,
      folderId,
      drop,
      ...(replace ? { replaceFileId: replace.id, baseVersionId: replace.versionId } : {}),
    });
    await putPart(d, t.uploadId, t.token, 1, text("two"));
    return () => completeUpload(d, t.uploadId, t.token);
  };
  return { ...w, d, p, space, other, file, review, folder, add, upload };
}
const conflict = { code: "conflict" };
describe("Dropped file audience", () => {
  it("binds a root approval to the actor, workspace, session, expiry and location without granting rights", async () => {
    const { review, d, p, space, other, file, clock, usageRow, upload } = setup();
    const { approval: drop, audience } = await review();
    expect(audience).toBe("workspace");
    expect(await review()).toMatchObject({levels:31,rootLevels:31});
    await expect(startUpload(d, other, { ...file, drop })).rejects.toMatchObject(conflict);
    await expect(startUpload(d, { ...p, filesSession: "elsewhere" } as Principal, { ...file, drop })).rejects.toMatchObject(conflict);
    await expect(startUpload(d, p, { ...file, drop, space })).rejects.toMatchObject(conflict);
    await expect(startUpload(d, p, { ...file, drop: { ...drop, expires: drop.expires + 1 } })).rejects.toMatchObject(conflict);
    expect(usageRow()?.reserved_bytes).toBe(0);
    const finish = await upload(drop);
    expect((await finish()).name).toBe(file.name);
    clock.t = drop.expires;
    await expect(startUpload(d, p, { ...file, drop })).rejects.toMatchObject(conflict);
  });
  it("keeps private parents and recipients hidden and invalidates review after a rename", async () => {
    const { review, d, p, other, folder, add, upload } = setup();
    const a = await folder(null, undefined, "Sensitive name"),
      b = await folder(a.id, undefined, "Design");
    await share(d, p, b.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    await add(a.id, CAROL);
    const reply = await review(b.id, other);
    expect(reply).toMatchObject({ name: "Design", audience: "shared",levels:29,rootLevels:31 });
    expect(reply.access.map((a) => a.role).sort()).toEqual(["editor", "viewer"]);
    for (const hidden of [a.id, a.name, CAROL, BOB]) expect(JSON.stringify(reply)).not.toContain(hidden);
    const { approval } = await review(b.id);
    await renameFolder(d, p, a.id, "Changed");
    await expect(upload(approval, b.id)).rejects.toMatchObject(conflict);
    await expect(folder(b.id, approval)).rejects.toMatchObject(conflict);
  });
  it("only imports through newly created directories in this batch", async () => {
    const { folder, review, upload, add } = setup();
    const a = await folder(),
      old = await folder(a.id);
    const { approval } = await review(a.id);
    await expect(folder(old.id, approval)).rejects.toMatchObject(conflict);
    const b = await folder(a.id, approval),
      c = await folder(b.id, approval);
    await expect(upload((await review(a.id)).approval, c.id)).rejects.toMatchObject(conflict);
    const publish = await upload(approval, c.id);
    expect((await publish()).folderId).toBe(c.id);
    await add(b.id);
    await expect(upload(approval, c.id)).rejects.toMatchObject(conflict);
  });
  it("releases the upload when an ancestor gains a share during transfer", async () => {
    const { folder, review, add, upload, usageRow, raw } = setup();
    const a = await folder(),
      b = await folder(a.id);
    const publish = await upload((await review(b.id)).approval, b.id);
    await add(a.id);
    await expect(publish()).rejects.toMatchObject(conflict);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(raw.prepare("SELECT * FROM file").all()).toHaveLength(0);
  });
  it("checks direct shares, invitations, apps following changes and exact version before replacement", async () => {
    const { d, p, folder, review, add, upload, file, raw, clock, usageRow } = setup();
    const home = await folder();
    const old = await writeFile(d, p, { folderId: home.id, name: file.name, bytes: text("one") });
    const { approval } = await review(home.id);
    const lookup = async () =>
      (await preflight(d, p, { folder: home.id, space: "private", names: [file.name], reviewReplacement: true }))[0]!.audience!;
    await expect(upload(approval, home.id, old)).rejects.toMatchObject(conflict);
    const initial = await lookup();
    expect(initial).toMatchObject({ direct: 0, external: 0, apps: 0 });
    await add(old.id);
    raw
      .prepare(
        "INSERT INTO file_invitation(id,org_id,sender_id,sender_email,target_id,recipient_email,role,created_at,expires_at,updated_at,state) VALUES ('invite1',?,?,'me@example.test',?,'external@example.test','viewer',0,?,0,'pending')",
      )
      .run(ORG, ADA, old.id, clock.t + 9999);
    for (const v of [null, old.versionId])
      raw
        .prepare(
          "INSERT INTO files_app_grant(id,org_id,app_id,app_name,origin,installation,owner,file_id,version_id,action,created_at,expires_at) VALUES (?,?,'notes','Notes','https://notes.test','install',?,?,?,'read',0,?)",
        )
        .run(v ?? "current", ORG, ADA, old.id, v, clock.t + 9999);
    const now = await lookup();
    expect(now).toMatchObject({ direct: 1, external: 1, apps: 1 });
    expect(JSON.stringify(now)).not.toContain("external@example");
    await expect(upload({ ...approval, replace: initial.proof }, home.id, old)).rejects.toMatchObject(conflict);
    const publish = await upload({ ...approval, replace: now.proof }, home.id, old);
    await add(old.id, CAROL);
    await expect(publish()).rejects.toMatchObject(conflict);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 3 });
    expect((await getFile(d, p, old.id)).file.versionId).toBe(old.versionId);
    const renew = { ...approval, replace: (await lookup()).proof };
    const good = await upload(renew, home.id, old);
    await good();
    expect((await getFile(d, p, old.id)).file.versionId).not.toBe(old.versionId);
    await expect(upload(renew, home.id, old)).rejects.toMatchObject(conflict);
  });
  it("guards the final atomic write against a late folder change", async () => {
    const { d, folder, review, upload, raw, usageRow } = setup();
    const { id } = await folder();
    const publish = await upload((await review(id)).approval, id);
    const batch = d.db.batch.bind(d.db);
    let changed = false;
    d.db.batch = (async (stmts: D1PreparedStatement[]) => {
      if (!changed && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("files_upload_guard"))) {
        raw.prepare("UPDATE folder SET name='Moved' WHERE id=?").run(id);
        changed = true;
      }
      return batch(stmts);
    }) as D1Database["batch"];
    await expect(publish()).rejects.toMatchObject(conflict);
    expect(changed).toBe(true);
    expect(usageRow()).toMatchObject({ reserved_bytes: 0, used_bytes: 0 });
    expect(raw.prepare("SELECT * FROM file").all()).toHaveLength(0);
  });
});
