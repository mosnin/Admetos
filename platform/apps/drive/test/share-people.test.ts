import { describe, it, expect } from "vitest";
import { DRIVE_EVENT_TYPES, FilesCommand, type SharePeopleCommand, type SharePeopleReplies, type FilesContext } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { accessReport, applyAccountsEvent, createFolder, renameFile, share, sharingControls, writeFile, unshare } from "../src/drive.js";
import { world, person, ADA, BOB, CAROL, ORG, text } from "./harness.js";

const people = [BOB, CAROL].map((userId) => ({ userId, role: "member" as const }));
const recipients = [
  { userId: BOB, role: "commenter" as const },
  { userId: CAROL, role: "editor" as const },
];
const me = person(ADA, "owner");
async function setup() {
  const w = world(),
    d = w.drive;
  const folder = await createFolder(d, me, { space: { kind: "private", userId: ADA }, name: "Field work", parentId: null });
  const file = await writeFile(d, me, { folderId: folder.id, name: "Station.txt", bytes: text("Meeting at 09.30") });
  const run = (request: SharePeopleCommand, context: FilesContext = { members: people }) =>
    command(d, me, request, context) as Promise<SharePeopleReplies["sharePeople"]>;
  const a: SharePeopleCommand = {
    op: "sharePeople",
    id: file.id,
    recipients,
    message: "Review the station list",
    expiresAt: new Date(d.now() + 7200000).toISOString(),
  };
  const roles = () => Promise.all(people.map((m) => accessReport(d, me, file.id, m).then((r) => r.role)));
  const notices = () => w.raw.prepare("SELECT user_id,note FROM files_notice ORDER BY user_id").all();
  return { w, d, folder, file, run, a, roles, notices };
}

describe("Reviewed member sharing", () => {
  it.each(["file", "folder"])("adds the reviewed %s rights, messages, expiry and audit together", async (kind) => {
    const { w, d, folder, file, run, a, roles, notices } = await setup();
    if (kind === "folder") a.id = folder.id;
    const review = await run(a);
    expect(review).toMatchObject({
      name: kind === "folder" ? folder.name : file.name,
      status: "review",
      recipients: recipients.map((m) => ({ ...m, current: "none", decision: "share" })),
    });
    expect(await roles()).toEqual(["none", "none"]);
    expect(notices()).toEqual([]);
    const apply = { ...a, confirm: review.confirm };
    expect((await run(apply)).status).toBe("granted");
    expect(notices()).toEqual(people.map((m) => ({ user_id: m.userId, note: a.message })));
    expect(w.audit().filter((v) => v.action === kind + ".shared")).toHaveLength(2);
    expect(w.outbox().filter((v) => v.type === DRIVE_EVENT_TYPES.fileShared)).toHaveLength(kind === "file" ? 2 : 0);
    expect(JSON.stringify(w.outbox())).not.toContain(a.message!);
    expect(await roles()).toEqual(["commenter", "editor"]);
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    const next = await run(a);
    expect(next.recipients.map((r) => r.decision)).toEqual(["direct", "direct"]);
    expect((await run({ ...a, confirm: next.confirm })).status).toBe("unchanged");
    expect(notices()).toHaveLength(2);
    const { id } = w.raw.prepare("SELECT id FROM share WHERE grantee_id=?").get(BOB) as { id: string };
    await unshare(d, me, id);
    expect(notices()).toHaveLength(1);
    expect(await roles()).toEqual(["none", "editor"]);
    w.clock.t += 7200001;
    expect(await roles()).toEqual(["none", "none"]);
  });
  it("keeps existing direct and sufficient inherited access unchanged", async () => {
    const { d, folder, file, run, a, roles, notices, w } = await setup();
    await share(d, me, file.id, {
      grantee: { kind: "person", userId: BOB },
      role: "viewer",
      expiresAt: new Date(d.now() + 10000).toISOString(),
    });
    await share(d, me, folder.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    const review = await run(a);
    expect(review.recipients.map((v) => v.decision)).toEqual(["direct", "existing"]);
    expect((await run({ ...a, confirm: review.confirm })).status).toBe("unchanged");
    expect(notices()).toEqual([]);
    expect(await roles()).toEqual(["viewer", "editor"]);
    w.clock.t += 10000;
    expect(await roles()).toEqual(["none", "editor"]);
  });
  it("requires live members and rejects self, guest, personal, read-only and duplicate targets", async () => {
    const { a, d, run } = await setup();
    expect(FilesCommand.safeParse({ ...a, recipients: [] }).success).toBe(false);
    expect(FilesCommand.safeParse({ ...a, recipients: [...recipients, recipients[0]] }).success).toBe(false);
    expect(
      FilesCommand.safeParse({ ...a, recipients: Array.from({ length: 9 }, (_, i) => ({ userId: "usr_" + i, role: "viewer" })) }).success,
    ).toBe(false);
    expect(FilesCommand.safeParse({ ...a, recipients: [{ userId: BOB, role: "manager" }] }).success).toBe(false);
    expect(FilesCommand.safeParse({ ...a, members: people }).success).toBe(false);
    expect(FilesCommand.safeParse({ ...a, message: "x".repeat(501) }).success).toBe(false);
    await expect(run({ ...a, expiresAt: new Date(d.now()).toISOString() })).rejects.toMatchObject({ code: "invalid" });
    await expect(run(a, { members: [people[0]!] })).rejects.toMatchObject({ code: "not_found" });
    await expect(
      run({ ...a, recipients: [{ userId: ADA, role: "viewer" }] }, { members: [{ userId: ADA, role: "owner" }] }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(command(d, person(ADA, "owner", ORG, { personal: true }), a, { members: people })).rejects.toMatchObject({
      code: "forbidden",
    });
    if (me.kind !== "person") throw new Error();
    const guest = {
      item: a.id,
      invitation: "invitation",
      role: "editor" as const,
      sender: "guest@example.test",
      expiresAt: a.expiresAt!,
      recipientOrg: ORG,
    };
    await expect(command(d, { ...me, guest }, a, { members: people })).rejects.toMatchObject({ code: "forbidden" });
    await expect(command(d, { ...me, scopes: [] }, a, { members: people })).rejects.toMatchObject({ code: "forbidden" });
    await expect(command(d, person(BOB), a, { members: people })).rejects.toThrow();
  });
  it.each([
    "role",
    "directory",
    "time",
    "note",
    "expiry",
    "reparent access",
    "manager control",
    "member team",
    "policy",
    "rename",
    "revision",
  ])("refuses a stale %s before applying", async (change) => {
    const { w, d, folder, file, run, a, notices } = await setup();
    const review = await run(a);
    const apply = { ...a, confirm: review.confirm };
    const context: FilesContext = { members: people };
    if (change === "role") apply.recipients = [{ userId: BOB, role: "editor" }, recipients[1]!];
    if (change === "directory") context.members = [{ userId: BOB, role: "admin" }, people[1]!];
    if (change === "time") w.clock.t += 600001;
    if (change === "note") apply.message = "";
    if (change === "expiry") delete apply.expiresAt;
    if (change === "reparent access") await share(d, me, folder.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    if (change === "manager control") await sharingControls(d, me, file.id, false);
    if (change === "member team")
      await applyAccountsEvent(d, {
        id: "evt_teams019234",
        source: "adm://accounts",
        type: "com.admetos.accounts.member.teams_changed",
        orgid: ORG,
        data: { org: ORG, by: ADA, userId: BOB, role: "member", teams: ["tem_0123456789abcdefghijklmnop"], membershipVersion: 3 },
      });
    if (change === "policy") await command(d, me, { op: "createRule", name: "Private records", actions: ["share"], mode: "block" });
    if (change === "rename") await renameFile(d, me, file.id, "Another name.txt");
    if (change === "revision") w.raw.prepare("UPDATE file SET revision=revision+1 WHERE id=?").run(file.id);
    await expect(run(apply, context)).rejects.toMatchObject({ code: change === "policy" ? "forbidden" : "conflict" });
    expect(notices()).toHaveLength(0);
    expect(w.audit().some((a) => a.action === "file.shared")).toBe(false);
  });
  it("can share with all eight selected members without notifying anyone", async () => {
    const { a, run, notices, w } = await setup();
    delete a.message;
    delete a.expiresAt;
    const members = Array.from({ length: 8 }, (_, i) => ({ userId: "usr_reader" + i, role: "member" as const }));
    a.recipients = members.map(({ userId }) => ({ userId, role: "viewer" }));
    const review = await run(a, { members });
    expect((await run({ ...a, confirm: review.confirm }, { members })).status).toBe("granted");
    expect(w.audit().filter((v) => v.action === "file.shared")).toHaveLength(8);
    expect(w.outbox().filter((v) => v.type === DRIVE_EVENT_TYPES.fileShared)).toHaveLength(8);
    expect(notices()).toEqual([]);
    expect(w.raw.prepare("SELECT grantee_id, expires_at FROM share ORDER BY grantee_id").all()).toEqual(
      members.map((m) => ({ grantee_id: m.userId, expires_at: null })),
    );
  });

  it("keeps a team role ceiling while adding another member", async () => {
    const { d, run, a, notices } = await setup();
    const team = "tem_0123456789abcdefghijklmnop";
    await applyAccountsEvent(d, {
      id: "evt_library019242",
      source: "adm://accounts",
      type: "com.admetos.accounts.member.teams_changed",
      orgid: ORG,
      data: { org: ORG, by: ADA, userId: BOB, role: "member", teams: [team], membershipVersion: 1 },
    });
    const project = await writeFile(d, me, { space: { kind: "team", teamId: team }, name: "Map.txt", bytes: text("route") });
    const roles = (await command(
      d,
      me,
      { op: "libraryRoles", team },
      { memberRole: "member" },
    )) as import("@admetos/contracts").LibraryRoleReplies["libraryRoles"];
    await command(d, me, { op: "setLibraryRole", team, ...roles.items[0]!, role: "viewer" }, { memberRole: "member" });
    a.id = project.id;
    const review = await run(a);
    expect(review.recipients.map((r) => [r.current, r.decision])).toEqual([
      ["viewer", "ceiling"],
      ["none", "share"],
    ]);
    expect((await run({ ...a, confirm: review.confirm })).status).toBe("granted");
    expect(notices()).toEqual([{ user_id: CAROL, note: a.message }]);
    expect((await accessReport(d, me, a.id, people[0])).role).toBe("viewer");
    expect((await accessReport(d, me, a.id, people[1])).role).toBe("editor");
  });

  it.each(["file", "parent", "team"])("rejects a concurrent %s change at the write boundary", async (source) => {
    const { d, w, run, a, folder, notices, roles } = await setup();
    const apply = { ...a, confirm: (await run(a)).confirm };
    const batch = d.db.batch.bind(d.db);
    let changed = false;
    d.db.batch = (async (stmts: D1PreparedStatement[]) => {
      if (!changed && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO share("))) {
        changed = true;
        if (source === "file") w.raw.prepare("UPDATE file SET revision=revision+1 WHERE id=?").run(a.id);
        if (source === "parent") w.raw.prepare("UPDATE folder SET name='Updated' WHERE id=?").run(folder.id);
        if (source === "team")
          await applyAccountsEvent(d, {
            id: "evt_member126421",
            source: "adm://accounts",
            type: "com.admetos.accounts.member.teams_changed",
            orgid: ORG,
            data: { org: ORG, by: ADA, userId: BOB, role: "member", teams: ["tem_0123456789abcdefghijklmnop"], membershipVersion: 1 },
          });
      }
      return batch(stmts);
    }) as D1Database["batch"];
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    expect(changed).toBe(true);
    expect(notices()).toEqual([]);
    expect(await roles()).toEqual(["none", "none"]);
  });

  it("rolls back all access, notifications, events and audit entries on a failed second write", async () => {
    const { w, run, a, roles, notices } = await setup();
    const apply = { ...a, confirm: (await run(a)).confirm };
    w.raw.exec(`CREATE TRIGGER late_failure BEFORE INSERT ON files_notice WHEN NEW.user_id='${CAROL}' BEGIN SELECT RAISE(IGNORE); END`);
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    expect(notices()).toHaveLength(0);
    expect(await roles()).toEqual(["none", "none"]);
    expect(w.audit().some((v) => v.action === "file.shared")).toBe(false);
    expect(w.outbox().some((v) => v.type === DRIVE_EVENT_TYPES.fileShared)).toBe(false);
    w.raw.exec("DROP TRIGGER late_failure");
    expect((await run(apply)).status).toBe("granted");
  });
});
