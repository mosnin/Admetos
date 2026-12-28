import { describe, it, expect } from "vitest";
import { createFolder, share, unshare, writeFile, trash } from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, person, text, world } from "./harness.js";
import { command } from "../src/commands.js";

const owner = person(ADA),
  bob = person(BOB),
  carol = person(CAROL);
const mine = { kind: "private" as const, userId: ADA };
describe("Reviewing a recipient", () => {
  it("offers only live contacts for files still visible to the person who shared them", async () => {
    const { drive: d, clock } = world();
    const f = await writeFile(d, owner, { space: mine, name: "private.txt", bytes: text("Note") });
    const users = (p = owner) => command(d, p, { op: "recentPeople" });
    const first = await share(d, owner, f.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    clock.t += 10;
    await share(d, owner, f.id, {
      role: "viewer",
      grantee: { kind: "person", userId: CAROL },
      expiresAt: new Date(clock.t + 1000).toISOString(),
    });
    expect(await users()).toEqual({ users: [CAROL, BOB] });
    expect(await users(bob)).toEqual({ users: [] });
    expect(await users({ ...owner, orgId: ORG + "2" })).toEqual({ users: [] });
    await unshare(d, owner, first.shareId);
    expect(await users()).toEqual({ users: [CAROL] });
    clock.t += 1000;
    expect(await users()).toEqual({ users: [] });
    await share(d, owner, f.id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    await trash(d, owner, f.id);
    expect(await users()).toEqual({ users: [] });
  });
  it("explains inherited grants without exposing the parent to a direct editor", async () => {
    const { drive: d } = world();
    const folder = await createFolder(d, owner, { space: mine, name: "Private matters", parentId: null });
    const f = await writeFile(d, owner, { folderId: folder.id, name: "Message.txt", bytes: text("Note") });
    await share(d, owner, folder.id, { role: "commenter", grantee: { kind: "person", userId: BOB } });
    await share(d, owner, f.id, { role: "editor", grantee: { kind: "person", userId: CAROL } });
    const req = { op: "access" as const, explain: true, id: f.id, user: BOB };
    const expected = { locations: { 0: { name: folder.name, id: folder.id } }, role: "commenter" };
    expect(await command(d, owner, req, { memberRole: "member" })).toMatchObject(expected);
    expect(await command(d, bob, req)).toMatchObject(expected);
    expect(await command(d, carol, req, { memberRole: "member" })).toEqual({
      sources: [{ via: "folder", role: "commenter" }],
      without: {},
      manager: false,
      role: "commenter",
    });
    expect(await command(d, bob, { ...req, explain: false })).not.toHaveProperty("locations");
  });
});
