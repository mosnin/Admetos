import { describe, it, expect } from "vitest";
import type { TeamMoveReview } from "@admetos/contracts";
import {
  applyAccountsEvent,
  copyFile,
  createFolder,
  getFile,
  listFolder,
  purge,
  readLink,
  readSigned,
  readZip,
  renameFile,
  requestFiles,
  restoreVersion,
  share,
  signedUrl,
  startUpload,
  trash,
  writeFile,
  zipUrl,
} from "../src/drive.js";
import { manageDesktop } from "../src/desktop-store.js";
import { command } from "../src/commands.js";
import { ADA, BOB, CAROL, ORG, person, text, world } from "./harness.js";
const team = "tem_0123456789abcdefghijklmnop";
const space = { kind: "team" as const, teamId: team },
  mine = { kind: "private" as const, userId: BOB };
let seq = 0;
async function setup() {
  const w = world(),
    d = w.drive;
  const bob = { ...person(BOB), filesSession: "browser:bob" },
    ada = { ...person(ADA, "owner"), filesSession: "browser:ada" },
    carol = person(CAROL);
  if (bob.kind !== "person" || ada.kind !== "person") throw new Error("A workspace member is required");
  const member = (userId: string, teams: string[], membershipVersion = 1) =>
    applyAccountsEvent(d, {
      id: "evt_library" + String(++seq).padStart(6, "0"),
      source: "adm://accounts",
      type: "com.admetos.accounts.member.teams_changed",
      orgid: ORG,
      data: { org: ORG, by: ADA, userId, role: "member", teams, membershipVersion },
    });
  await member(BOB, [team]);
  const parent = await createFolder(d, bob, { name: "Outside", space: mine, parentId: null });
  const root = await createFolder(d, bob, { name: "Proposal", space: mine, parentId: parent.id });
  const sub = await createFolder(d, bob, { name: "Research", space: mine, parentId: root.id });
  const file = await writeFile(d, bob, { name: "Forecast.md", space: mine, folderId: sub.id, bytes: text("first") });
  const next = await writeFile(d, bob, {
    name: "Forecast.md",
    replaceFileId: file.id,
    space: mine,
    folderId: sub.id,
    bytes: text("second"),
  });
  const review = (id = root.id, p = bob) => command(d, p, { op: "teamMoveReview", id, team }) as Promise<TeamMoveReview>;
  const move = ({ id, expires, proof }: TeamMoveReview, p = bob) =>
    command(d, p, { op: "teamMove", id, team, proof, expires, endsExistingShares: true });
  const usage = (area = "team:" + team) =>
    w.raw.prepare("SELECT used,attributed,reserved FROM files_space_usage WHERE org_id=? AND area=?").get(ORG, area);
  const keys = () => w.raw.prepare("SELECT file_id,id,object_key,bytes,counted FROM file_version ORDER BY id").all();
  const budget = (ceiling: number | null, revision = 0) =>
    command(d, ada, { op: "setBudget", area: "team:" + team, ceiling, warning: 80, revision });
  return { ...w, d, bob, ada, carol, parent, root, sub, file, next, review, move, member, usage, keys, budget };
}
describe("Reviewed team transfer", () => {
  it("preserves all ids and versions, drops outside grants, and reassigns physical bytes exactly once", async () => {
    const { d, bob, ada, carol, parent, root, sub, file, next, review, move, member, usage, keys, usageRow, outbox, audit, raw } =
      await setup();
    const recipient = "usr_alex001";
    await member(recipient, [team]);
    const colleague = person(recipient);
    await share(d, bob, parent.id, { grantee: { kind: "person", userId: CAROL }, role: "commenter" });
    await share(d, bob, file.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const link = await share(d, bob, file.id, {
      grantee: { kind: "link" },
      role: "viewer",
      expiresAt: new Date(d.now() + 3600000).toISOString(),
    });
    const linkId = link.linkUrl!.split("/").at(-1)!;
    await requestFiles(d, bob, sub.id, {});
    const url = new URL((await signedUrl(d, bob, file.id)).url);
    const zip = new URL((await zipUrl(d, bob, root.id)).url);
    const prior = keys(),
      amount = usageRow();
    const before = await review();
    expect(before).toMatchObject({
      team,
      id: root.id,
      files: 1,
      folders: 2,
      versions: 2,
      bytes: 6,
      historyBytes: 11,
      addedBytes: 11,
      available: null,
      ceiling: null,
      role: "editor",
      members: 2,
      roles: {},
      fits: true,
      direct: 1,
      inherited: 1,
      links: 1,
      endLinks: 1,
    });
    expect(JSON.stringify(before)).not.toContain(recipient);
    expect(before.roles).toEqual({});
    expect(before).not.toHaveProperty("used");
    expect(before).not.toHaveProperty("reserved");
    await expect(getFile(d, colleague, file.id)).rejects.toThrow();
    expect((await getFile(d, carol, file.id)).file.id).toBe(file.id);
    expect(await readLink(d, linkId)).toBeDefined();
    const events = outbox().length;
    expect(await move(before)).toMatchObject({ files: 1, folders: 2, versions: 2, addedBytes: 11, team, id: root.id });
    expect((await listFolder(d, bob, { space })).folders.map((f) => f.id)).toEqual([root.id]);
    expect((await listFolder(d, bob, { space: mine, folderId: parent.id })).folders).toEqual([]);
    expect((await listFolder(d, ada, { folderId: root.id })).folders[0]).toMatchObject({ space, id: sub.id, parentId: root.id });
    const current = await getFile(d, colleague, file.id);
    expect(current.file).toMatchObject({ id: file.id, space, versionId: next.versionId, folderId: sub.id });
    expect(current.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(current.shares).toEqual([]);
    expect((await listFolder(d, carol, { folderId: parent.id })).folders).toEqual([]);
    await expect(getFile(d, carol, file.id)).rejects.toThrow();
    await expect(readLink(d, linkId)).rejects.toThrow();
    await expect(
      readSigned(d, file.id, next.versionId, Number(url.searchParams.get("exp")), url.searchParams.get("d")!, url.searchParams.get("sig")!),
    ).rejects.toThrow();
    await expect(
      readZip(d, zip.pathname.split("/").at(-1)!, Number(zip.searchParams.get("exp")), zip.searchParams.get("sig")!),
    ).rejects.toThrow();
    expect(keys()).toEqual(prior);
    expect(usageRow()).toEqual(amount);
    expect(usage()).toMatchObject({ used: 11, attributed: 11 });
    expect(usage("private")).toMatchObject({ used: 0, attributed: 0 });
    expect(raw.prepare("SELECT * FROM files_team_move").all()).toHaveLength(0);
    expect(audit().at(-1)).toMatchObject({ action: "library.transferred", target: root.id, actor_id: BOB });
    expect(
      outbox()
        .slice(events)
        .map((o) => o.data),
    ).toEqual([expect.objectContaining({ space: "team", fileId: file.id, folderId: sub.id })]);
    await expect(move(before)).rejects.toThrow();
    await restoreVersion(d, colleague, file.id, file.versionId);
    expect(usage()).toMatchObject({ used: 11, attributed: 11 });
    await trash(d, colleague, file.id);
    await purge(d, colleague, file.id);
    expect(usage()).toMatchObject({ used: 0, attributed: 0 });
    expect(usageRow()?.used_bytes).toBe(0);
  });
  it("counts retained versions with repeated keys, existing copies and references outside the transfer", async () => {
    const { d, bob, root, file, review, move, usage, usageRow } = await setup();
    const elsewhere = await copyFile(d, bob, file.id, { space: mine, folderId: null });
    const existing = await copyFile(d, bob, file.id, { space, folderId: null });
    await copyFile(d, bob, file.id, { space: mine, folderId: root.id });
    await restoreVersion(d, bob, file.id, file.versionId);
    const current = await review();
    expect(current).toMatchObject({ addedBytes: 5, available: null, files: 2, versions: 4, historyBytes: 22 });
    await move(current);
    expect(usageRow()?.used_bytes).toBe(11);
    expect(usage()).toEqual({ used: 11, reserved: 0, attributed: 11 });
    expect(usage("private")).toEqual({ used: 6, reserved: 0, attributed: 0 });
    for (const id of [existing.id, elsewhere.id]) {
      await trash(d, bob, id);
      await purge(d, bob, id);
    }
    expect(usage()).toMatchObject({ used: 11, attributed: 11 });
    expect(usage("private")).toMatchObject({ used: 0, attributed: 0 });
  });
  it("accounts for outstanding reservations before moving just a file", async () => {
    const { d, bob, review, move, file, budget, usage } = await setup();
    await budget(12);
    await startUpload(d, bob, { name: "Hold.txt", bytes: 2, folderId: null, space });
    const plan = await review(file.id);
    expect(plan).toMatchObject({ files: 1, folders: 0, addedBytes: 11, fits: false, ceiling: 12, available: 10 });
    await expect(move(plan)).rejects.toMatchObject({ code: "quota_exceeded" });
    await budget(13, 1);
    await expect(move(plan)).rejects.toMatchObject({ code: "conflict" });
    await move(await review(file.id));
    expect((await getFile(d, bob, file.id)).file).toMatchObject({ folderId: null, space });
    expect(usage()).toMatchObject({ used: 11, reserved: 2 });
  });
});

describe("Team transfer races and policy", () => {
  it("keeps the review with its session, org, owner, source and lifetime", async () => {
    const { d, root, file, bob, ada, review, move, clock } = await setup();
    const receipt = await review();
    await expect(move(receipt, { ...bob, filesSession: "other" })).rejects.toMatchObject({ code: "conflict" });
    await expect(move({ ...receipt, id: file.id })).rejects.toMatchObject({ code: "conflict" });
    await expect(move({ ...receipt, expires: clock.t + 1 })).rejects.toMatchObject({ code: "conflict" });
    await expect(
      command(d, bob, {
        op: "teamMove",
        id: root.id,
        team,
        proof: receipt.proof,
        expires: receipt.expires,
        endsExistingShares: false,
      } as never),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(review(root.id, ada)).rejects.toThrow();
    await expect(review(root.id, { ...bob, filesSession: "" })).rejects.toThrow();
    if (bob.kind !== "person") throw new Error("Expected a member");
    await expect(review(root.id, { ...bob, personal: true })).rejects.toThrow();
    clock.t = receipt.expires;
    await expect(move(receipt)).rejects.toMatchObject({ code: "conflict" });
    expect((await getFile(d, bob, file.id)).file.space).toEqual(mine);
  });
  it("rejects a roster swap of equal size, a changed source, a changed audience and a lost membership", async () => {
    const { d, file, parent, bob, review, move, member } = await setup();
    await member(CAROL, [team]);
    let receipt = await review();
    await member(CAROL, [], 2);
    await member("usr_elena001", [team]);
    expect((await review()).members).toBe(receipt.members);
    await expect(move(receipt)).rejects.toMatchObject({ code: "conflict" });
    receipt = await review();
    await renameFile(d, bob, file.id, "Pending.md");
    await expect(move(receipt)).rejects.toMatchObject({ code: "conflict" });
    receipt = await review();
    await share(d, bob, parent.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    await expect(move(receipt)).rejects.toMatchObject({ code: "conflict" });
    receipt = await review();
    await member(BOB, [], 2);
    await expect(move(receipt)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("respects restricted ancestors, active uploads and uncleared historical versions", async () => {
    const { d, review, file, sub, parent, bob, raw } = await setup();
    await command(d, bob, { op: "delivery", id: parent.id, set: { scope: "readers", revision: 0, actions: ["copy"] } });
    await expect(review()).rejects.toMatchObject({ code: "forbidden" });
    await command(d, bob, { op: "delivery", id: parent.id, set: { scope: "readers", revision: 1, actions: [] } });
    raw.prepare("UPDATE file_version SET scan='pending' WHERE id=?").run(file.versionId);
    await expect(review()).rejects.toMatchObject({ code: "conflict" });
    raw.prepare("UPDATE file_version SET scan='clean' WHERE id=?").run(file.versionId);
    await expect(review()).resolves.toMatchObject({ versions: 2 });
    await startUpload(d, bob, { name: "Open.txt", space: mine, folderId: sub.id, bytes: 16 });
    await expect(review()).rejects.toMatchObject({ code: "conflict" });
  });
  it("rejects unreviewed changes to and from a team including a different team ID", async () => {
    const { raw, root, review, move, file } = await setup();
    const each = () =>
      [
        ["file", file.id],
        ["folder", root.id],
      ] as const;
    for (const [table, id] of each()) {
      expect(() => raw.prepare("UPDATE " + table + " SET space_kind='team', space_ref=? WHERE id=?").run(team, id)).toThrow(
        /team_move_stale/,
      );
    }
    await move(await review());
    for (const [table, id] of each()) {
      expect(() => raw.prepare("UPDATE " + table + " SET space_kind='private',space_ref=? WHERE id=?").run(BOB, id)).toThrow(
        /team_move_stale/,
      );
      expect(() => raw.prepare("UPDATE " + table + " SET space_ref=? WHERE id=?").run(team + "z", id)).toThrow(/team_move_stale/);
    }
  });
  it("moves the full 500-item selection and refuses a larger one without partial changes", async () => {
    const { raw, root, review, move, d, bob, file } = await setup();
    raw
      .prepare(
        `WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM numbers WHERE n<498)
      INSERT INTO folder(id,org_id,space_kind,space_ref,parent_id,name,created_by_type,created_by,created_at)
      SELECT printf('fld_test%016d',n),?,'private',?,?,printf('Attachment %d',n),'user',?,? FROM numbers`,
      )
      .run(ORG, BOB, root.id, BOB, d.now());
    await expect(review()).rejects.toMatchObject({ code: "invalid" });
    raw.prepare("DELETE FROM folder WHERE id=?").run("fld_test0000000000000498");
    const plan = await review();
    expect(plan).toMatchObject({ folders: 499, files: 1 });
    await expect(move(plan)).resolves.toMatchObject({ folders: 499, files: 1 });
    expect((await getFile(d, bob, file.id)).file.space).toEqual(space);
    expect(raw.prepare("SELECT count(*) n FROM folder WHERE space_kind='team' AND space_ref=?").get(team)).toMatchObject({ n: 499 });
  });
  it.each(["invite", "share", "request", "app", "desktop", "sync", "handoff"] as const)(
    "blocks a late %s grant prepared in the old space",
    async (action) => {
      const { raw, root, review, move, d, bob, ada, next, audit } = await setup();
      const actor = { person: BOB, workspace: ORG };
      if (action === "desktop")
        await manageDesktop(
          d,
          { ...ada, filesSession: "y".repeat(43) },
          { op: "policy", actor: { person: ADA, workspace: ORG }, revision: 0, enabled: true },
        );
      d.fileInstallation = async () => ({ name: "Notes", epoch: "epoch1" });
      const plan = await review();
      const batch = d.db.batch.bind(d.db);
      const insertion = {
        invite: "INSERT OR IGNORE INTO file_invitation",
        app: "INSERT INTO files_app_grant",
        sync: "INSERT OR IGNORE INTO files_sync_pair",
        desktop: "INSERT OR IGNORE INTO files_desktop",
        handoff: "INSERT OR IGNORE INTO files_handoff",
        share: "INSERT INTO share",
        request: "INSERT INTO share",
      }[action];
      let transferred = false;
      d.db.batch = (async (stmts: D1PreparedStatement[]) => {
        if (!transferred && stmts.some((s) => (s as unknown as { sql: string }).sql.includes(insertion))) {
          transferred = true;
          await move(plan);
        }
        return batch(stmts);
      }) as D1Database["batch"];
      const attempt = async () => {
        if (action === "sync") return command(d, bob, { op: "pairFolder", root: root.id, actor, label: "Office" });
        if (action === "desktop")
          return manageDesktop(
            d,
            { ...bob, filesSession: "z".repeat(43) },
            { op: "connect", actor, root: root.id, label: "Lab", hours: 1, confirmed: true },
            { id: "mnt_" + "a".repeat(24), digest: "d".repeat(43), ticket: "e".repeat(16) + "." + "a".repeat(32) },
          );
        if (action === "handoff") {
          const { digest } = (await command(d, bob, { op: "handoffPreview", id: root.id })) as { digest: string };
          return command(
            d,
            bob,
            { op: "offerHandoff", id: root.id, recipient: CAROL, digest, former: "none", keepLinks: false },
            { memberRole: "member" },
          );
        }
        if (action === "request") return requestFiles(d, bob, root.id, {});
        if (action === "share")
          return share(d, bob, next.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer", message: "Ready" });
        if (action === "app")
          return command(
            d,
            bob,
            { op: "connect", id: next.id, version: next.versionId, tracking: "latest", action: "read", days: 7 },
            { app: { id: "notes", origin: "https://notes.test" } },
          );
        return command(
          d,
          bob,
          {
            op: "invite",
            id: root.id,
            email: "other@example.test",
            role: "viewer",
            note: "Review",
            expiresAt: new Date(d.now() + 3600000).toISOString(),
          },
          { verifiedEmail: "bob@example.test" },
        );
      };
      await expect(attempt()).rejects.toMatchObject({ code: "conflict" });
      expect(transferred).toBe(true);
      expect((await getFile(d, bob, next.id)).file.space).toEqual(space);
      for (const table of [
        "share",
        "file_invitation",
        "files_app_grant",
        "files_notice",
        "files_sync_pair",
        "files_desktop",
        "files_handoff",
      ]) {
        expect(raw.prepare("SELECT count(*) n FROM " + table).get()).toMatchObject({ n: 0 });
      }
      expect(audit().filter((row) => ["file.invited", "file.shared", "folder.shared", "app.connected"].includes(row.action))).toHaveLength(
        0,
      );
    },
  );
  it.each(["policy", "roster", "budget", "source", "failure"] as const)("rolls back a last-instant %s change", async (reason) => {
    const { d, bob, root, sub, file, review, move, raw, usageRow, usage, keys, outbox, audit } = await setup();
    await share(d, bob, file.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" });
    const plan = await review(),
      previous = keys(),
      account = usageRow(),
      old = usage("private"),
      log = audit(),
      events = outbox();
    const batch = d.db.batch.bind(d.db);
    let injected = false;
    d.db.batch = (async (stmts: D1PreparedStatement[]) => {
      if (!injected && stmts.some((s) => (s as unknown as { sql: string }).sql.includes("INSERT INTO files_team_move"))) {
        injected = true;
        if (reason === "policy")
          raw
            .prepare(
              "INSERT INTO files_delivery(org_id,target,scope,actions,revision,updated_at,updated_by) VALUES(?,?,'readers','[\"copy\"]',1,0,?)",
            )
            .run(ORG, root.id, ADA);
        if (reason === "roster") raw.prepare("UPDATE team_member SET library_role='viewer' WHERE team_id=? AND user_id=?").run(team, BOB);
        if (reason === "budget") raw.prepare("INSERT INTO files_space_usage(org_id,area,ceiling) VALUES(?,?,1)").run(ORG, "team:" + team);
        if (reason === "source") raw.prepare("UPDATE folder SET name='Other' WHERE id=?").run(sub.id);
        if (reason === "failure")
          raw.exec(
            `CREATE TRIGGER forced_failure BEFORE INSERT ON audit_log WHEN NEW.action='library.transferred' BEGIN SELECT RAISE(ABORT,'interrupted'); END;`,
          );
      }
      return batch(stmts);
    }) as D1Database["batch"];
    if (reason === "failure") await expect(move(plan)).rejects.toThrow(/interrupted/);
    else await expect(move(plan)).rejects.toMatchObject({ code: "conflict" });
    expect(injected).toBe(true);
    const current = await getFile(d, bob, file.id);
    expect(current.file.space).toEqual(mine);
    expect(current.shares).toHaveLength(1);
    expect(keys()).toEqual(previous);
    expect(usageRow()).toEqual(account);
    expect(usage("private")).toEqual(old);
    expect(usage()?.used ?? 0).toBe(0);
    expect(audit()).toEqual(log);
    expect(outbox()).toEqual(events);
    expect(raw.prepare("SELECT * FROM files_team_move").all()).toHaveLength(0);
  });
});
