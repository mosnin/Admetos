import { it, expect, describe } from "vitest";
import type { AdminReplies, ExternalRecord, AuditFilter } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { actorOf, auditStmt, createFolder, requestFiles, share, startRequestUpload, unshare, writeFile } from "../src/drive.js";
import { ADA, BOB, ORG, OTHER_ORG, world, text, person } from "./harness.js";
async function setup() {
  const w = world(),
    d = w.drive,
    owner = person(ADA, "owner"),
    member = person(BOB);
  const group = await createFolder(d, owner, { name: "Team manual", parentId: null });
  const sub = await createFolder(d, owner, { name: "Section", parentId: group.id });
  const manual = await writeFile(d, owner, { folderId: sub.id, name: "Guide.md", bytes: text("Text") });
  const secret = await writeFile(d, member, { space: { kind: "private", userId: BOB }, name: "My banking.txt", bytes: text("Text") });
  const expiresAt = new Date(d.now() + 3600_000).toISOString();
  const create = (target: string, p = owner) => share(d, p, target, { grantee: { kind: "link" }, role: "viewer", expiresAt });
  const register = async (p = owner, scope: "workspace" | "mine" = "workspace", cursor?: string) =>
    command(d, p, { op: "register", scope, cursor }) as Promise<AdminReplies["register"]>;
  const audit = (filter: AuditFilter = {}, p = owner, cursor?: string) =>
    command(d, p, { op: "audit", filter, cursor }) as Promise<AdminReplies["audit"]>;
  const end = ({ id, channel, role, expires, target }: ExternalRecord, p = owner) =>
    command(d, p, { op: "closeExposure", id, channel, role, expires, target });
  return { ...w, d, owner, member, group, sub, manual, secret, create, register, expiresAt, audit, end };
}
describe("Files security review", () => {
  it("keeps private records out of other managers’ searches even with the item id, and never returns link secrets", async () => {
    const { owner, member, secret, manual, create, register, audit, end } = await setup();
    const link = await create(secret.id, member);
    const grant = await create(manual.id);
    const rows = await register(owner);
    expect(rows.items.map((r) => r.id)).toEqual([grant.shareId]);
    const own = await register(member, "mine");
    expect(own.items.map((r) => r.id)).toEqual([link.shareId]);
    expect(JSON.stringify(own)).not.toContain(link.linkUrl!.split("/").pop());
    await expect(register(member)).rejects.toMatchObject({ code: "forbidden" });
    await expect(audit({}, member)).rejects.toMatchObject({ code: "forbidden" });
    expect((await audit({ target: secret.id })).items).toEqual([]);
    expect(JSON.stringify(await audit())).not.toContain(secret.name);
    expect((await register(person(ADA, "owner", OTHER_ORG))).items).toEqual([]);
    await expect(end(own.items[0]!)).rejects.toThrow();
    await expect(end({ ...rows.items[0]!, role: "editor" })).rejects.toMatchObject({ code: "conflict" });
    await end(rows.items[0]!);
    expect((await register()).items).toEqual([]);
    await end(own.items[0]!, member);
    expect((await register(member, "mine")).items).toEqual([]);
  });
  it("resolves inherited exposure within a real folder and distinguishes non-readable requests", async () => {
    const { d, owner, group, sub, manual, secret, member, create, expiresAt } = await setup();
    const view = await create(group.id);
    await create(secret.id, member);
    await requestFiles(d, owner, group.id, {});
    const flags = () =>
      command(d, owner, { op: "exposure", ids: [group.id, sub.id, manual.id, secret.id] }) as Promise<AdminReplies["exposure"]>;
    const before = await flags();
    expect(before[manual.id]).toEqual([{ channel: "link", inherited: true, expires: expiresAt }]);
    expect(before[group.id]).toHaveLength(2);
    expect(before[secret.id]).toBeUndefined();
    await unshare(d, owner, view.shareId);
    expect(Object.keys(await flags())).toEqual([group.id]);
  });
  it("shows request usage and aborts pending transfers on confirmed closure", async () => {
    const { d, owner, group, register, usageRow, end } = await setup();
    const grant = await requestFiles(d, owner, group.id, { maxFiles: 2, maxBytes: 4096, note: "do not show" });
    await startRequestUpload(d, grant.token, { name: "memo.txt", bytes: 190 });
    const row = (await register()).items[0]!;
    expect(row).toMatchObject({ id: grant.shareId, channel: "request", capacity: { used: 1, limit: 2, bytes: 190, limitBytes: 4096 } });
    expect(JSON.stringify(row)).not.toContain("do not show");
    await end(row);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await expect(startRequestUpload(d, grant.token, { name: "memo.txt", bytes: 1 })).rejects.toThrow();
  });
  it("avoids disclosing recipient data and separates pending from accepted access", async () => {
    const { d, owner, manual, register, expiresAt, end } = await setup();
    const { id } = (await command(
      d,
      owner,
      { op: "invite", id: manual.id, role: "viewer", email: "guest@example.org", note: "personal", expiresAt },
      { verifiedEmail: "me@example.org" },
    )) as { id: string };
    const list = await register();
    expect(list.items[0]).toMatchObject({ id, channel: "invitation", pending: true });
    expect(JSON.stringify(list)).not.toContain("example.org");
    expect(await command(d, owner, { op: "exposure", ids: [manual.id] })).toEqual({});
    await end(list.items[0]!);
    expect((await register()).items).toEqual([]);
  });
  it("narrows the existing activity scope, allow-lists context and paginates tied timestamps", async () => {
    const { owner, manual, d, audit } = await setup();
    const filter = {
      from: new Date(d.now()).toISOString(),
      before: new Date(d.now() + 1).toISOString(),
      actor: ADA,
      product: "candor",
      action: "connect",
      target: manual.id,
    };
    await d.db.batch(
      Array.from({ length: 54 }, () =>
        auditStmt(d, ORG, actorOf(owner), "app.connected", manual.id, { app: "candor", raw: "private metadata", role: "edit" }),
      ),
    );
    const page = await audit(filter);
    expect(page.items).toHaveLength(50);
    expect(page.items[0]).toMatchObject({ product: "candor", context: ["Role · edit"] });
    expect(JSON.stringify(page)).not.toContain("private metadata");
    const next = await audit(filter, owner, page.cursor!);
    expect(new Set([...page.items, ...next.items].map((r) => r.id)).size).toBe(54);
    expect((await audit({ ...filter, kind: "link" })).items).toHaveLength(0);
    expect((await audit({ ...filter, actor: BOB })).items).toHaveLength(0);
    expect((await audit({ ...filter, product: "other" })).items).toHaveLength(0);
    await expect(audit({ ...filter, before: filter.from })).rejects.toMatchObject({ code: "invalid" });
  });
  it("does not skip grants with identical dates when one is removed between pages", async () => {
    const { manual, create, register, owner, end } = await setup();
    for (let i = 0; i < 23; i++) await create(manual.id);
    const page = await register();
    expect(page.items).toHaveLength(20);
    await end(page.items[0]!);
    const next = await register(owner, "workspace", page.cursor!);
    expect(next.items).toHaveLength(3);
    expect(new Set([...page.items, ...next.items].map((r) => r.id)).size).toBe(23);
  });
});
