import { describe, it, expect } from "vitest";
import type { BudgetCommand, BudgetReplies, FileDigest } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  applyAccountsEvent,
  writeFile,
  startUpload,
  startRequestUpload,
  abortRequestUpload,
  requestFiles,
  abortUpload,
  copyFile,
  usage,
  purge,
  trash,
  attachFile,
  restoreVersion,
  applyBulkPlan,
  planCopy,
  createFolder,
  setQuota,
} from "../src/drive.js";
import { ADA, BOB, ORG, CAROL, person, text, world, appP } from "./harness.js";

const owner = person(ADA, "owner"),
  bob = person(BOB),
  carol = person(CAROL);
const teamId = "tem_0123456789abcdefghijklmnop",
  area = "team:" + teamId;
const space = { kind: "team" as const, teamId };
async function setup() {
  const w = world(),
    d = w.drive;
  await applyAccountsEvent(d, {
    id: "evt_teams1",
    source: "adm://accounts",
    type: "com.admetos.accounts.member.teams_changed",
    orgid: ORG,
    data: { org: ORG, userId: BOB, role: "member", by: ADA, teams: [teamId], membershipVersion: 1 },
  });
  const run = <T extends BudgetCommand>(a: T, p = owner) => command(d, p, a) as Promise<BudgetReplies[T["op"]]>;
  const set = (key: string, ceiling: number | null, revision = 0, p = owner) =>
    run({ op: "setBudget", area: key, ceiling, warning: 80, revision }, p);
  const report = () => run({ op: "storageBudgets" });
  const row = async (key: string) => (await report()).items.find((t) => t.area === key);
  const start = (bytes: number) => startUpload(d, bob, { space, folderId: null, name: "Large.txt", bytes });
  const reconcile = async () => {
    const { items, totals } = await report();
    const oracle = w.raw
      .prepare("SELECT COALESCE(sum(bytes),0) n FROM (SELECT max(bytes) bytes FROM file_version WHERE org_id=? GROUP BY object_key)")
      .get(ORG);
    expect(oracle?.n).toBe(totals.charged);
    expect(totals.charged).toBe(totals.accountBytes);
    expect(totals.reserved + totals.drafts).toBe(totals.accountReserved);
    expect(items.reduce((n, i) => n + i.attributed, 0)).toBe(totals.charged);
    expect(items.reduce((n, i) => n + i.used, 0)).toBe(totals.represented);
    expect(w.raw.prepare("SELECT * FROM files_space_object WHERE refs<=0 OR billable>1 LIMIT 1").get()).toBeUndefined();
  };
  return { ...w, d, set, run, start, report, row, reconcile };
}

describe("Library limits within an account cap", () => {
  it("serializes simultaneous reservations, denies competing stale limits and releases only once", async () => {
    const { d, set, start, row, run, reconcile } = await setup();
    expect((await set(area, 10)).revision).toBe(1);
    await expect(set(area, 40)).rejects.toThrow();
    const attempts = await Promise.allSettled([start(8), start(8)]);
    const win = attempts.find((r) => r.status === "fulfilled");
    expect(attempts.filter((r) => r.status === "rejected")).toMatchObject([{ reason: { code: "quota_exceeded" } }]);
    expect(await row(area)).toMatchObject({ ceiling: 10, used: 0, reserved: 8, status: "warning" });
    expect(await run({ op: "allowance", area }, bob)).toEqual({ available: 2, ceiling: 10, warning: 80, status: "warning" });
    await expect(run({ op: "allowance", area }, carol)).rejects.toThrow();
    expect((await run({ op: "storageBudgets", alerts: true })).items.map((i) => i.area)).toEqual([area]);
    const sub = await createFolder(d, bob, { parentId: null, name: "In team", space });
    expect(await run({ op: "allowance", area: "workspace", item: sub.id }, bob)).toMatchObject({ available: 2 });
    expect((await usage(d, owner)).budgetAlerts).toBe(1);
    expect((await usage(d, bob)).budgetAlerts).toBeUndefined();
    await expect(set(area, 7, 1)).rejects.toThrow();
    await reconcile();
    const ticket = win!.value;
    await abortUpload(d, ticket.uploadId, ticket.token);
    await abortUpload(d, ticket.uploadId, ticket.token);
    expect(await row(area)).toMatchObject({ used: 0, reserved: 0, status: "normal" });
    expect((await usage(d, owner)).budgetAlerts).toBeUndefined();
    await reconcile();
  });
  it("rolls back link and account holds when upload creation fails", async () => {
    const { d, raw, reconcile, row } = await setup();
    const folder = await createFolder(d, owner, { parentId: null, name: "Collect" });
    const link = await requestFiles(d, owner, folder.id, { maxFiles: 1, maxBytes: 10 });
    const send = () => startRequestUpload(d, link.token, { name: "card.txt", bytes: 9 });
    const counts = () => raw.prepare("SELECT used_files,used_bytes FROM share WHERE id=?").get(link.shareId);
    raw.exec("CREATE TRIGGER simulate BEFORE INSERT ON upload BEGIN SELECT RAISE(ABORT,'simulate'); END;");
    await expect(send()).rejects.toThrow(/simulate/);
    expect(counts()).toEqual({ used_files: 0, used_bytes: 0 });
    expect((await usage(d, owner)).reservedBytes).toBe(0);
    raw.exec("DROP TRIGGER simulate");
    const ticket = await send();
    await expect(send()).rejects.toMatchObject({ code: "quota_exceeded" });
    expect(counts()).toEqual({ used_files: 1, used_bytes: 9 });
    expect(await row("workspace")).toMatchObject({ reserved: 9 });
    await reconcile();
    await abortRequestUpload(d, link.token, ticket.uploadId, ticket.token);
    expect(counts()).toEqual({ used_files: 0, used_bytes: 0 });
    await reconcile();
  });
  it("counts one physical object across copies, history, private handoff boundaries and last-reference deletion", async () => {
    const { d, set, row, reconcile, report } = await setup();
    const priv = await writeFile(d, owner, { name: "My journal.txt", space: { kind: "private", userId: ADA }, bytes: text("abcde") });
    await set(area, 5);
    const to = { space, folderId: null };
    const first = await copyFile(d, owner, priv.id, to);
    const next = await copyFile(d, bob, first.id, to);
    expect(await row(area)).toMatchObject({ used: 5, attributed: 0, reserved: 0, status: "full" });
    await set("app:notes", 4);
    await expect(attachFile(d, owner, priv.id, priv.versionId, "notes")).rejects.toMatchObject({ code: "quota_exceeded" });
    await set("app:notes", 5, 1);
    const attachment = await attachFile(d, owner, priv.id, priv.versionId, "notes");
    expect(await row("app:notes")).toMatchObject({ used: 5, attributed: 0 });
    expect((await report()).totals).toMatchObject({ represented: 15, charged: 5 });
    for (const value of [ADA, priv.name, priv.id, priv.sha256, priv.versionId]) expect(JSON.stringify(await report())).not.toContain(value);
    await reconcile();
    await trash(d, owner, priv.id);
    await purge(d, owner, priv.id);
    expect(await row("private")).toMatchObject({ used: 0, attributed: 0 });
    expect((await report()).totals).toMatchObject({ represented: 10, charged: 5 });
    await reconcile();
    for (const id of [first.id, next.id]) {
      await trash(d, owner, id);
      await purge(d, owner, id);
      await reconcile();
    }
    expect(await row("app:notes")).toMatchObject({ used: 5, attributed: 5 });
    await trash(d, owner, attachment.id);
    await purge(d, owner, attachment.id);
    expect((await report()).totals).toMatchObject({ represented: 0, charged: 0 });
    await reconcile();
  });
  it("handles upload reuse, retained revisions, a blocked folder copy and the original account cap", async () => {
    const { d, set, row, reconcile } = await setup();
    await set(area, 10);
    const f = await writeFile(d, bob, { space, name: "A.txt", bytes: text("12345") });
    await writeFile(d, bob, { space, name: "B.txt", bytes: text("12345") });
    expect(await row(area)).toMatchObject({ used: 5, attributed: 5, reserved: 0 });
    await writeFile(d, bob, { space, name: f.name, bytes: text("67890"), replaceFileId: f.id });
    await restoreVersion(d, bob, f.id, f.versionId);
    expect(await row(area)).toMatchObject({ used: 10, attributed: 10, reserved: 0 });
    const from = await createFolder(d, owner, { parentId: null, name: "Project" });
    await writeFile(d, owner, { folderId: from.id, name: "C.txt", bytes: text("x") });
    const plan = await planCopy(d, owner, { folderId: from.id, into: { space, folderId: null } });
    const done = await applyBulkPlan(d, owner, plan);
    expect(done.skipped).toMatchObject([{ reason: "quota_exceeded" }]);
    await reconcile();
    await setQuota(d, owner, 12);
    await expect(set(area, 13, 1)).rejects.toThrow();
    await set(area, null, 1);
    await expect(writeFile(d, bob, { name: "big", space, bytes: text("aa") })).rejects.toMatchObject({ code: "quota_exceeded" });
    await reconcile();
  });
  it("enforces budgets on an app principal, limits reporting and suppresses alerts after a role change", async () => {
    const { d, set, row, run, reconcile, clock } = await setup();
    await set("app:notes", 4);
    const app = appP("notes");
    const put = () => writeFile(d, app, { name: "Memo.txt", space: { kind: "app", appId: "notes" }, bytes: text("abcd") });
    await put();
    await expect(put()).rejects.toMatchObject({ code: "quota_exceeded" });
    expect(await row("app:notes")).toMatchObject({ attributed: 4, reserved: 0, status: "full" });
    await expect(run({ op: "storageBudgets" }, bob)).rejects.toThrow();
    await expect(set("app:notes", 200, 1, bob)).rejects.toThrow();
    await expect(set("private", 400)).rejects.toThrow();
    await expect(set("team:tem_zzzzzzzzzzzzzzzzzzzzzzzzzz", 4)).rejects.toThrow();
    await reconcile();
    clock.t = Date.parse("2026-03-02T09:05Z");
    const result = (await command(d, owner, {
      op: "digestSettings",
      settings: { frequency: "hourly", hour: 9, zone: "UTC", quiet: null, shares: false, requests: false, reviews: false, storage: true },
      revision: null,
    })) as FileDigest;
    expect(result.entries).toMatchObject([{ kind: "budget" }]);
    const lower = (await command(d, person(ADA), { op: "digest", open: true })) as FileDigest;
    expect(lower.unread).toBe(0);
  });
});
