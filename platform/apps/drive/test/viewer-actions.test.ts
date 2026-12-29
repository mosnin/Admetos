import { describe, it, expect } from "vitest";
import { FileViewerTool, type ViewerToolCommand, type ViewerToolReplies } from "@admetos/contracts";
import { filesClient } from "@admetos/sdk/files";
import { command } from "../src/commands.js";
import { getFile, putPart, writeFile, completeUpload } from "../src/drive.js";
import { selectedUpload } from "../src/connections.js";
import { ADA, ORG, BOB, world, person, appP, http, text } from "./harness.js";

const origin = "https://notes.example.com";
const tool: FileViewerTool = {
  id: "format",
  label: "Format note",
  purpose: "Edit plain text",
  url: origin + "/format",
  access: "edit",
  types: ["text/*"],
};
async function setup(action: FileViewerTool = { ...tool }) {
  const w = world(),
    d = w.drive,
    owner = person(ADA);
  const installed = { name: "Notes", epoch: "1", actions: { run: [action] } };
  d.fileInstallation = async (org, app, site) => (org === ORG && site === origin && app === "notes" ? installed : null);
  const file = await writeFile(d, owner, {
    name: "Project.txt",
    space: { kind: "private", userId: ADA },
    bytes: text("First"),
    mediaType: "text/plain",
  });
  const actor = { workspace: ORG, person: ADA };
  const input = { file: file.id, version: file.versionId, actor, app: "notes", action: "format", origin };
  const run = <T extends ViewerToolCommand>(a: T) => command(d, owner, a) as Promise<ViewerToolReplies[T["op"]]>;
  const review = async () => run({ op: "reviewFileAction", ...input });
  const plan = async () => {
    const { proof, expires } = await review();
    return { op: "approveFileAction" as const, ...input, proof, expires, days: 1 as const };
  };
  return { w, d, owner, file, actor, installed, run, review, input, plan };
}
describe("Viewer tools", () => {
  it("runs on an exact HTTPS app page only", async () => {
    for (const url of [
      "http://notes.example.com/format",
      origin + "/format?f={urn}",
      origin + "/format#grant",
      "https://u@notes.example.com/page",
      origin + "/../format",
    ])
      expect(FileViewerTool.safeParse({ ...tool, url }).success).toBe(false);
    const { review } = await setup({ ...tool, url: "https://other.org/format" });
    await expect(review()).rejects.toThrow();
  });
  it("ties a tool grant to its approval, actor, installation epoch and original version", async () => {
    const { w, owner, d, installed, plan, run, input, file } = await setup();
    const approval = await plan();
    expect(await command(d, owner, { op: "apps" })).toEqual([]);
    await expect(run({ ...approval, actor: { ...input.actor, person: BOB } })).rejects.toThrow();
    await expect(run({ ...approval, origin: "https://other.org" })).rejects.toThrow();
    await expect(run({ ...approval, proof: "0".repeat(64) })).rejects.toThrow();
    installed.epoch = "2";
    await expect(run(approval)).rejects.toThrow();
    installed.epoch = "1";
    w.clock.t += 610000;
    await expect(run(approval)).rejects.toThrow();
    const next = await plan();
    await writeFile(d, owner, { name: file.name, replaceFileId: file.id, bytes: text("Changed") });
    await expect(run(next)).rejects.toThrow();
  });
  it("launches a non-bearer identifier, accepts one version, rejects stale or different types and honors revocation before publish", async () => {
    const { w, owner, d, installed, plan, run, file } = await setup();
    const { grant, url } = await run(await plan());
    expect(url).toBe(origin + "/format#admetosFile=" + grant);
    expect(w.raw.prepare("SELECT detail FROM audit_log WHERE action='app.connected'").get()?.detail).toContain("format");
    const h = await http(w),
      token = await h.appToken("notes");
    const app = filesClient({
      apiOrigin: "https://drive.test",
      accessToken: async () => token,
      fetch: (async (url: string, init: RequestInit) => h.app.request(url, init)) as typeof fetch,
    });
    const launch = { person: ADA, workspace: ORG, action: "format", url: tool.url, access: "edit" as const };
    const selection = await app.openAction(grant, launch);
    expect(selection).toEqual(await app.selection(grant));
    for (const mismatch of [
      { person: BOB },
      { workspace: "another" },
      { action: "other" },
      { url: origin + "/other" },
      { url: "https://other.example.com/format" },
      { access: "read" as const },
    ])
      await expect(app.openAction(grant, { ...launch, ...mismatch })).rejects.toMatchObject({ status: 404 });
    await expect(app.openAction(grant, { ...launch, url: tool.url + "?grant=" + grant })).rejects.toMatchObject({ status: 400 });
    expect(selection).toMatchObject({
      viewerAction: "format",
      grant: { id: grant, action: "edit" },
      file: { tracking: "latest", versionId: file.versionId },
    });
    const write = (replace: typeof selection.file, body: string) =>
      app.upload({ replace, name: file.name, data: new Blob([body], { type: "text/plain" }) });
    const v = await write(selection.file, "Formatted");
    expect(v).toMatchObject({ version: 2, id: file.id });
    await expect(write(selection.file, "Older")).rejects.toThrow();
    const current = await app.selection(grant);
    await expect(write(current.file, "%PDF-1.6")).rejects.toThrow();
    expect((await getFile(d, owner, file.id)).file.version).toBe(2);
    installed.actions.run[0]!.purpose = "Unexpected purpose";
    await expect(app.selection(grant)).rejects.toMatchObject({ status: 404 });
    installed.actions.run[0]!.purpose = tool.purpose;
    const ticket = await selectedUpload(d, appP("notes"), grant, { version: v.versionId, bytes: 4 });
    await putPart(d, ticket.uploadId, ticket.token, 1, text("Edit"));
    await command(d, owner, { op: "disconnect", id: grant });
    await expect(app.openAction(grant, launch)).rejects.toMatchObject({ status: 404 });
    await expect(completeUpload(d, ticket.uploadId, ticket.token)).rejects.toThrow();
    expect(w.usageRow()?.reserved_bytes).toBe(0);
  });
  it("retains only the reviewed revision for read access", async () => {
    const { owner, d, plan, run, file } = await setup({ ...tool, access: "read" });
    const { grant } = await run(await plan());
    await writeFile(d, owner, { name: file.name, bytes: text("Second"), replaceFileId: file.id });
    expect(await command(d, owner, { op: "apps" })).toMatchObject([{ file: { versionId: file.versionId, tracking: "keep" } }]);
    await expect(selectedUpload(d, appP("notes"), grant, { version: file.versionId, bytes: 4 })).rejects.toThrow();
  });
  it("reopens without accumulating rights, changing expiry or reviving a revoked approval", async () => {
    const { d, owner, review, plan, run, file, w } = await setup();
    const request = await plan();
    await expect(command(d, { ...owner, filesSession: "new" } as typeof owner, request)).rejects.toMatchObject({ code: "conflict" });
    const attempts = await Promise.allSettled([run(request), run(request)]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const opened = attempts.find((r) => r.status === "fulfilled")!.value;
    w.clock.t += 20000;
    const active = await review();
    expect(active.existing).toEqual({ id: opened.grant, expiresAt: opened.expiresAt });
    await expect(run({ ...(await plan()), days: 7 })).resolves.toEqual({ ...opened, reused: true });
    expect(await command(d, owner, { op: "apps", file: file.id })).toHaveLength(1);
    const next = await plan();
    await command(d, owner, { op: "disconnect", id: opened.grant });
    await expect(run(next)).rejects.toMatchObject({ code: "conflict" });
    expect((await review()).existing).toBeUndefined();
    const replacement = await run(await plan());
    expect(replacement.grant).not.toBe(opened.grant);
    w.clock.t = Date.parse(replacement.expiresAt);
    expect((await review()).existing).toBeUndefined();
  });
});
