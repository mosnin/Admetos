import { describe, it, expect } from "vitest";
import { FilesCommand, type FileAccess } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { createFolder, getFile, listFolder, roleFor, share, writeFile } from "../src/drive.js";
import { agent, person, text, world, ADA, BOB, CAROL, AGENT, OTHER_AGENT, ORG } from "./harness.js";

async function setup() {
  const { drive: d, clock, audit, raw } = world();
  const p = person(ADA),
    viewer = person(BOB),
    editor = person(CAROL);
  const space = { kind: "private" as const, userId: ADA };
  const root = await createFolder(d, p, { space, name: "Finance team", parentId: null });
  const file = await writeFile(d, p, { name: "Plan.md", space, folderId: root.id, bytes: text("Private plan") });
  const who = agent(AGENT.id);
  const grantee = { kind: "agent" as const, agentId: AGENT.id };
  const exp = (ms: number) => new Date(clock.t + ms).toISOString();
  const req = { op: "access" as const, id: file.id, agent: AGENT.id, explain: true };
  const read = (actor = p) => command(d, actor, req) as Promise<FileAccess>;
  let installed = true;
  d.filePrincipal = async (q) => (q.kind === "agent" && q.org === ORG && q.id === AGENT.id && installed ? { kind: "agent" } : null);
  return {
    d,
    clock,
    audit,
    raw,
    p,
    root,
    file,
    who,
    grantee,
    exp,
    viewer,
    editor,
    req,
    read,
    remove: () => {
      installed = false;
    },
  };
}
describe("Access with an expiration", () => {
  it("resolves direct and inherited access for a current agent, then closes both on the second", async () => {
    const { d, clock, p, root, file, who, grantee, exp, read } = await setup();
    const early = exp(60000),
      late = exp(120000);
    await share(d, p, root.id, { grantee, role: "commenter", expiresAt: late });
    const direct = await share(d, p, file.id, { grantee, role: "editor", expiresAt: early });
    const result = await read();
    expect(result.role).toBe("editor");
    expect(result.without[direct.shareId]).toBe("commenter");
    expect(result.sources).toContainEqual({ via: "direct", grant: direct.shareId, role: "editor", expiresAt: early });
    const idx = result.sources.findIndex((s) => s.via === "folder");
    expect(result.locations?.[idx]).toMatchObject({ name: root.name, id: root.id });
    expect(result.sources[idx]).toEqual({ via: "folder", role: "commenter", expiresAt: late });
    expect(roleFor((await getFile(d, who, file.id)).level)).toBe("editor");
    clock.t += 60000;
    expect(await read()).toMatchObject({ role: "commenter", without: {}, sources: [{ via: "folder" }] });
    expect(roleFor((await getFile(d, who, file.id)).level)).toBe("commenter");
    clock.t += 60000;
    expect(await read()).toMatchObject({ role: "none", sources: [] });
    await expect(getFile(d, who, file.id)).rejects.toThrow();
    await expect(listFolder(d, who, { folderId: root.id })).rejects.toThrow();
  });
  it("keeps hidden ancestors private, checks the agent independently and refuses a mixed subject", async () => {
    const { d, p, root, file, viewer, editor, grantee, read, req, remove } = await setup();
    expect(FilesCommand.safeParse({ ...req, user: BOB }).success).toBe(false);
    await share(d, p, root.id, { grantee, role: "viewer" });
    await share(d, p, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await share(d, p, file.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    await expect(read(viewer)).rejects.toThrow();
    const r = await read(editor);
    expect(r.role).toBe("viewer");
    expect(r.locations).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(root.id);
    await expect(command(d, p, { ...req, agent: OTHER_AGENT.id })).rejects.toMatchObject({ code: "not_found" });
    const direct = await share(d, p, file.id, { grantee, role: "commenter" });
    remove();
    await expect(read()).rejects.toMatchObject({ code: "not_found" });
    await expect(share(d, p, file.id, { grantee, role: "viewer" })).rejects.toMatchObject({ code: "not_found" });
    await expect(command(d, p, { op: "updateShare", id: direct.shareId, role: "editor", expiresAt: null })).rejects.toMatchObject({
      code: "not_found",
    });
  });
  it("preserves a precise expiration on a role-only change and rejects an older review", async () => {
    const { d, p, file, read, grantee, exp, audit } = await setup();
    const expiresAt = exp(1234567);
    const { shareId: id } = await share(d, p, file.id, { grantee, role: "viewer", expiresAt });
    const expected = { role: "viewer" as const, expiresAt };
    const edit = { op: "updateShare" as const, id, role: "commenter" as const, expected, expiresAt };
    await command(d, p, edit);
    expect((await read()).sources[0]).toEqual({ role: "commenter", via: "direct", grant: id, expiresAt });
    const seen = audit();
    for (const snapshot of [expected, { role: "commenter" as const, expiresAt: null }]) {
      await expect(command(d, p, { ...edit, role: "editor", expiresAt: null, expected: snapshot })).rejects.toMatchObject({
        code: "conflict",
      });
    }
    expect(audit()).toEqual(seen);
    expect((await read()).sources[0]?.expiresAt).toBe(expiresAt);
  });
});
