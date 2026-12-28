import { describe, expect, it } from "vitest";
import { command } from "../src/commands.js";
import { getFile, limitedFolder, share, sharingControls, trash, unshare, writeFile } from "../src/drive.js";
import { ADA, AGENT, BOB, OTHER_AGENT, agent, person, text, world } from "./harness.js";

async function setup() {
  const { drive: d, clock } = world(),
    p = person(ADA, "owner");
  const space = { kind: "private" as const, userId: ADA };
  const file = await writeFile(d, p, { name: "Audience.md", bytes: text("original"), space });
  const check = { op: "agentAccess" as const, id: file.id, agent: AGENT.id };
  const offer = () =>
    share(d, p, file.id, { grantee: { kind: "agent", agentId: AGENT.id }, role: "viewer", expiresAt: new Date(clock.t + 40000).toISOString() });
  return { clock, d, p, file, check, offer, space };
}
describe("the attachment audience", () => {
  it("checks exactly the intended agent and never changes a grant during preflight", async () => {
    const { d, p, clock, file, offer, check } = await setup();
    expect(await command(d, p, check)).toMatchObject({ canShare: true, role: "none", versionId: file.versionId });
    expect((await getFile(d, p, file.id)).shares).toHaveLength(0);
    await expect(getFile(d, agent(), file.id)).rejects.toMatchObject({ code: "not_found" });
    const { shareId } = await offer();
    expect(await command(d, p, check)).toMatchObject({ role: "viewer" });
    expect((await getFile(d, agent(), file.id)).file.id).toBe(file.id);
    expect(await command(d, p, { ...check, agent: OTHER_AGENT.id })).toMatchObject({ role: "none" });
    await unshare(d, p, shareId);
    expect(await command(d, p, check)).toMatchObject({ role: "none" });
    await offer();
    clock.t += 41000;
    expect(await command(d, p, check)).toMatchObject({ role: "none" });
    await expect(getFile(d, agent(), file.id)).rejects.toMatchObject({ code: "not_found" });
  });
  it("uses inherited workspace access and does not accept authority from the caller", async () => {
    const { d, p, check } = await setup();
    const f = await writeFile(d, p, { name: "Budget", bytes: text("review") });
    expect(await command(d, p, { ...check, id: f.id })).toMatchObject({ role: "editor" });
    await sharingControls(d, p, f.id, false);
    expect(await command(d, person(BOB), { ...check, id: f.id })).toMatchObject({ canShare: false, canCopy: false });
    await expect(command(d, p, { ...check, role: "editor" } as typeof check)).rejects.toMatchObject({ code: "invalid" });
    await expect(command(d, person(BOB), check)).rejects.toMatchObject({ code: "not_found" });
    await expect(command(d, agent(), check)).rejects.toMatchObject({ code: "invalid" });
  });
  it("checks a pinned revision against its file, scanning state, and Trash", async () => {
    const { d, p, file, check, space } = await setup();
    const f = await writeFile(d, p, { name: file.name, space, replaceFileId: file.id, bytes: text("second") });
    expect(await command(d, p, { ...check, version: file.versionId })).toMatchObject({ versionId: f.versionId });
    const other = await writeFile(d, p, { name: "X", bytes: text("x") });
    await expect(command(d, p, { ...check, version: other.versionId })).rejects.toMatchObject({ code: "not_found" });
    await d.db.prepare("UPDATE file SET scan='pending' WHERE id=?").bind(file.id).run();
    await expect(command(d, p, check)).rejects.toMatchObject({ code: "blocked" });
    await d.db.prepare("UPDATE file SET scan='clean' WHERE id=?").bind(file.id).run();
    await trash(d, p, file.id);
    await expect(command(d, p, check)).rejects.toMatchObject({ code: "conflict" });
  });
  it("refuses limited items and prevents forwarding the item by copy in the composer", async () => {
    const { d, p, space, check } = await setup();
    const folder = await limitedFolder(d, p, "workspace", "Finance");
    const f = await writeFile(d, p, { space, folderId: folder.id, name: "Private", bytes: text("x") });
    await expect(command(d, p, { ...check, id: f.id })).rejects.toMatchObject({ code: "forbidden" });
  });
});
