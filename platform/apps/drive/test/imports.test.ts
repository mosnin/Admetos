import { describe, it, expect } from "vitest";
import type { ImportItem, ImportCommand, ImportReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { createFolder, share, unshare, writeFile, renameFile, trash } from "../src/drive.js";
import { world, person, ADA, BOB, ORG, OTHER_ORG, text, PERSONAL_ORG } from "./harness.js";

async function setup() {
  const { drive: d, raw } = world();
  const actor = { workspace: ORG, person: ADA };
  const me = person(ADA),
    other = person(BOB, "admin");
  const run = <T extends ImportCommand>(a: T, p = me) => command(d, p, a) as Promise<ImportReplies[T["op"]]>;
  const space = { kind: "private" as const, userId: ADA };
  const top = await createFolder(d, me, { parentId: null, name: "Drive copy", space });
  const dir = await createFolder(d, me, { parentId: top.id, name: "Pictures" });
  const file = await writeFile(d, me, { folderId: dir.id, name: "Review.txt", bytes: text("private") });
  const items: ImportItem[] = [
    { id: top.id, name: top.name, parent: null },
    { id: dir.id, name: dir.name, parent: top.id },
    { id: file.id, name: file.name, parent: dir.id, version: file.versionId, bytes: file.bytes, sha256: file.sha256 },
  ];
  const verify = () => run({ op: "verifyImport", items, actor });
  return { d, raw, me, other, actor, top, dir, file, run, verify, items };
}
describe("Export comparisons and reconciliation", () => {
  it("never answers a fingerprint query about another library, even for managers and existing readers", async () => {
    const { d, actor, file, other, me, run, items } = await setup();
    const shared = await writeFile(d, me, { name: "Public.txt", bytes: text("public") });
    const digests = [file, shared].map(({ sha256, bytes }) => ({ sha256, bytes }));
    expect(await run({ op: "compareImport", actor, items: digests })).toEqual([true, false]);
    await share(d, me, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    const otherActor = { ...actor, person: BOB };
    expect(await run({ op: "compareImport", actor: otherActor, items: digests }, other)).toEqual([false, false]);
    expect(await run({ op: "verifyImport", actor: otherActor, items }, other)).toEqual(["unavailable", "unavailable", "unavailable"]);
    for (const who of [other, person(ADA, "owner", OTHER_ORG)])
      await expect(run({ op: "verifyImport", actor, items }, who)).rejects.toMatchObject({ code: "forbidden" });
    const personal = person(ADA, "owner", PERSONAL_ORG, { personal: true });
    await writeFile(d, personal, { name: "Personal.txt", bytes: text("public") });
    expect(await run({ op: "compareImport", actor: { ...actor, workspace: PERSONAL_ORG }, items: digests }, personal)).toEqual([false, true]);
  });
  it("rechecks sharing on ancestors, current version, name, parent, digest, scan and deletion", async () => {
    const { d, raw, actor, me, top, dir, file, items, run, verify } = await setup();
    expect(await verify()).toEqual(["verified", "verified", "verified"]);
    const grant = await share(d, me, top.id, { grantee: { kind: "person", userId: BOB }, role: "editor" });
    expect(await verify()).toEqual(["shared", "shared", "shared"]);
    await unshare(d, me, grant.shareId);
    const last = items[2]!;
    if (!("version" in last)) throw new Error("Expected file");
    expect(
      await run({
        op: "verifyImport",
        actor,
        items: [
          { ...last, bytes: 0 },
          { ...last, parent: top.id },
          { ...last, sha256: "0".repeat(64) },
        ],
      }),
    ).toEqual(["changed", "changed", "changed"]);
    await renameFile(d, me, file.id, "Changed.txt");
    expect((await verify())[2]).toBe("changed");
    await renameFile(d, me, file.id, file.name);
    raw.prepare("UPDATE file SET scan='pending' WHERE id=?").run(file.id);
    expect((await verify())[2]).toBe("pending");
    raw.prepare("UPDATE file SET scan='clean' WHERE id=?").run(file.id);
    await writeFile(d, me, { name: file.name, bytes: text("private"), replaceFileId: file.id });
    expect((await verify())[2]).toBe("changed");
    await trash(d, me, dir.id);
    expect(await verify()).toEqual(["verified", "unavailable", "unavailable"]);
  });
  it("creates only personal bookmarks between accessible imported targets, idempotently", async () => {
    const { d, me, actor, other, file, top, run } = await setup();
    const link = { op: "importShortcut" as const, actor, location: top.id, target: file.id };
    expect(await run(link)).toEqual({ changed: 1 });
    expect(await run(link)).toEqual({ changed: 0 });
    await expect(run(link, other)).rejects.toThrow();
    const publicFile = await writeFile(d, me, { name: "Hello.txt", bytes: text("hello") });
    await expect(run({ ...link, target: publicFile.id })).rejects.toThrow();
  });
});
