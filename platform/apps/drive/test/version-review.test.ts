import { describe, expect, it } from "vitest";
import type { RecoveryCommand, VersionReview } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  copyFile,
  createFolder,
  limitedFolder,
  share,
  storageBreakdown,
  trash,
  unshare,
  versionAction,
  writeFile,
  type Drive,
  type Principal,
} from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, agent, appP, person, text, world } from "./harness.js";

type Params = Partial<Extract<RecoveryCommand, { op: "reviewVersions" }>>;
const owner = person(ADA, "owner"),
  member = person(BOB),
  manager = person(CAROL, "admin");
const space = { kind: "private" as const, userId: BOB };
const review = (d: Drive, user: Principal = member, more: Params = {}) =>
  command(d, user, { op: "reviewVersions", filter: "all", ...more }) as Promise<VersionReview>;
async function two(d: Drive, name: string, folderId: string | null = null, first = "123456789") {
  const one = await writeFile(d, member, { name, folderId, space, bytes: text(first) });
  const two = await writeFile(d, member, { name, folderId, space, replaceFileId: one.id, bytes: text("last") });
  return { one, two };
}
describe("Storage · review older versions", () => {
  it("separates aggregate totals from names and pages of private, limited and inherited files", async () => {
    const { drive: d, clock } = world();
    const root = await createFolder(d, member, { name: "Journal", parentId: null, space });
    const leaf = await createFolder(d, member, { name: "Summer", parentId: root.id, space });
    const { one } = await two(d, "Visits.txt", leaf.id);
    const limited = await limitedFolder(d, member, "workspace", "New place");
    const hidden = await two(d, "Restricted.txt", limited.id, "1234567890");
    await two(d, "Private.txt");
    expect((await storageBreakdown(d, owner)).history).toBeGreaterThan(0);
    for (const p of [owner, manager, person(BOB, "owner", OTHER_ORG)]) expect(await review(d, p)).toEqual({ items: [] });
    const permission = await share(d, member, root.id, { grantee: { kind: "person", userId: ADA }, role: "viewer" });
    const list = await review(d, owner);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: one.id,
      name: one.name,
      version: one.versionId,
      number: 1,
      current: 2,
      bytes: 9,
      readOnly: true,
    });
    expect(list.items[0]).not.toHaveProperty("exclusive");
    expect(JSON.stringify(list)).not.toContain(hidden.one.id);
    await unshare(d, member, permission.shareId);
    expect(await review(d, owner)).toEqual({ items: [] });
    await share(d, member, one.id, {
      grantee: { kind: "person", userId: CAROL },
      role: "editor",
      expiresAt: new Date(clock.t + 3600000).toISOString(),
    });
    expect((await review(d, manager)).items[0]?.readOnly).toBe(false);
    clock.t += 3600001;
    expect(await review(d, manager)).toEqual({ items: [] });
    await trash(d, member, root.id);
    expect((await review(d)).items.map((i) => i.name)).not.toContain(one.name);
  });
  it("shows size and exclusive bytes separately, preserves shared storage and excludes removed history", async () => {
    const { drive: d } = world();
    const one = await writeFile(d, member, { name: "Receipt %.txt", space, bytes: text("123456789") });
    const destination = await createFolder(d, member, { name: "Keep", parentId: null, space });
    await copyFile(d, member, one.id, { versionId: one.versionId, space, folderId: destination.id });
    await writeFile(d, member, { name: one.name, space, bytes: text("later"), replaceFileId: one.id });
    const list = await review(d, member, { name: "%" });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ bytes: 9, exclusive: 0 });
    expect(list.items[0]).not.toHaveProperty("object_key");
    expect(JSON.stringify(list)).not.toContain(destination.id);
    const before = await storageBreakdown(d, owner);
    await versionAction(d, member, one.id, one.versionId, "delete");
    expect(await storageBreakdown(d, owner)).toEqual(before);
    expect(await review(d)).toEqual({ items: [] });
  });
  it("treats retention and undo as kept, searches literally and never changes a file", async () => {
    const { drive: d, raw, clock, audit } = world();
    const { one } = await two(d, "Summary_一.md");
    const another = await two(d, "summary 2.txt", null, "abc");
    await two(d, "Programs.txt", null, "alpha");
    expect((await review(d)).items[0]).toMatchObject({ bytes: 9, exclusive: 9, kept: false });
    await versionAction(d, member, one.id, one.versionId, "keep");
    raw.prepare("UPDATE file_version SET undo_until=? WHERE id=?").run(clock.t + 100, another.one.versionId);
    const count = audit().length;
    expect((await review(d, member, { filter: "ordinary" })).items.map((r) => r.name)).toEqual(["Programs.txt"]);
    expect((await review(d, member, { filter: "kept", name: "SUMMARY" })).items.map((r) => r.bytes)).toEqual([9, 3]);
    expect((await review(d, member, { name: "_一" })).items.map((r) => r.name)).toEqual([one.name]);
    clock.t += 101;
    expect((await review(d, member, { filter: "kept" })).items.map((r) => r.version)).toEqual([one.versionId]);
    expect(audit()).toHaveLength(count);
  });
  it("uses a stable size and ID boundary even after deletion at equal size", async () => {
    const { drive: d } = world();
    const first = await writeFile(d, member, { name: "Team log.txt", space, bytes: text("000") });
    for (let n = 1; n <= 42; n++)
      await writeFile(d, member, { name: first.name, space, replaceFileId: first.id, bytes: text(String(n).padStart(3, "0")) });
    const page = await review(d);
    expect(page.items).toHaveLength(40);
    expect(page.before?.bytes).toBe(3);
    await versionAction(d, member, first.id, page.items.at(-1)!.version, "delete");
    const rest = await review(d, member, { before: page.before! });
    expect(rest.items).toHaveLength(2);
    expect(rest.before).toBeUndefined();
    expect(new Set([...page.items, ...rest.items].map((row) => row.version)).size).toBe(42);
  });
  it("declines invalid filters, delegated apps and agents", async () => {
    const { drive: d } = world();
    await expect(review(d, member, { name: "a".repeat(121) })).rejects.toMatchObject({ code: "invalid" });
    await expect(review(d, member, { before: { bytes: -1, version: "ver_" + "a".repeat(24) } })).rejects.toMatchObject({ code: "invalid" });
    for (const p of [agent(), appP(), person(ADA, "owner", ORG, { consent: "external" })]) await expect(review(d, p)).rejects.toThrow();
  });
});
