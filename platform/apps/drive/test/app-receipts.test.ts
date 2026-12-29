import { describe, it, expect } from "vitest";
import { AppManifest, type ViewerToolReplies, type ViewerToolCommand } from "@admetos/contracts";
import { filesClient } from "@admetos/sdk/files";
import { readFileSync } from "node:fs";
import { command } from "../src/commands.js";
import { receivedAppCopy } from "../src/app-receipts.js";
import { writeFile, trash, sweep, createFolder, getFile } from "../src/drive.js";
import { ADA, BOB, ORG, appP, http, person, text, world } from "./harness.js";

const manifest = AppManifest.parse(JSON.parse(readFileSync(new URL("../../candor/admetos-app.json", import.meta.url), "utf8")));
const tool = manifest.fileActions!.run![0]!;
const origin = "https://candor.sh";

async function setup() {
  const w = world(),
    d = w.drive;
  const owner = person(ADA, "admin"),
    app = appP("candor");
  const space = { kind: "private" as const, userId: ADA };
  const folder = await createFolder(d, owner, { space, parentId: null, name: "Internal work" });
  const bytes = text("Evidence version one");
  const file = await writeFile(d, owner, { space, folderId: folder.id, name: "A & B.txt", bytes });
  const record = { name: manifest.name, epoch: "one", actions: { run: [{ ...tool }] } };
  d.fileInstallation = async (org, app, site) => (org === ORG && app === "candor" && site === origin ? record : null);
  const input = { origin, app: "candor", file: file.id, version: file.versionId, action: tool.id, actor: { person: ADA, workspace: ORG } };
  const run = <A extends ViewerToolCommand>(a: A) => command(d, owner, a) as Promise<ViewerToolReplies[A["op"]]>;
  const review = () => run({ op: "reviewFileAction", ...input });
  const plan = async () => {
    const { proof, expires } = await review();
    return { op: "sendFileCopy" as const, ...input, proof, expires };
  };
  const open = (receipt: string) => receivedAppCopy(d, app, { receipt, action: tool.id, person: ADA });
  return { w, d, owner, app, file, record, input, run, review, plan, open };
}
describe("Open with an independent copy", () => {
  it("uses Candor’s declared action and sends one reviewed attachment under concurrent retries", async () => {
    const { w, owner, d, file, run, plan, open } = await setup();
    const approval = await plan();
    expect(await command(d, owner, { op: "apps" })).toEqual([]);
    const [first, second] = await Promise.all([run(approval), run(approval)]);
    expect(second).toEqual(first);
    expect(first.url).toBe(tool.url + "?admetosCopy=" + first.receipt);
    expect(first.receipt).toMatch(/^fcr_[A-Za-z0-9]{24}$/);
    expect(first.url).not.toContain(file.id);
    expect(w.raw.prepare("SELECT count(*) n FROM file WHERE space_kind='app'").get()).toEqual({ n: 1 });
    expect(w.raw.prepare("SELECT count(*) n FROM audit_log WHERE action='app.copy_sent'").get()).toEqual({ n: 1 });
    expect(w.usageRow()?.used_bytes).toBe(file.bytes);
    const attached = await open(first.receipt);
    expect(attached.id).not.toBe(file.id);
    expect(attached.versionId).not.toBe(file.versionId);
    expect(await command(d, owner, { op: "apps" })).toEqual([]);
    const h = await http(w),
      token = await h.appToken("candor");
    const installed = filesClient({
      apiOrigin: "https://drive.test",
      accessToken: async () => token,
      fetch: ((url: string, init: RequestInit) => h.app.request(url, init)) as typeof fetch,
    });
    const input = { receipt: first.receipt, person: ADA, action: tool.id };
    expect(await installed.receivedCopy(input)).toEqual(attached);
    await expect(installed.receivedCopy({ ...input, person: BOB })).rejects.toMatchObject({ status: 404 });
    await expect(installed.metadata(file.id)).rejects.toMatchObject({ status: 404 });
    await writeFile(d, owner, { replaceFileId: file.id, bytes: text("Evidence version two"), name: file.name });
    const current = await installed.metadata(attached.id);
    expect(current.file).toMatchObject({
      versionId: attached.versionId,
      space: { kind: "app", appId: "candor" },
      bytes: file.bytes,
      name: file.name,
    });
    expect(await open(first.receipt)).toEqual(attached);
    w.clock.t += 16 * 60000;
    await expect(open(first.receipt)).rejects.toMatchObject({ code: "not_found" });
    await sweep(d);
    expect(w.raw.prepare("SELECT count(*) n FROM files_app_receipt").get()).toEqual({ n: 0 });
    expect((await installed.metadata(attached.id)).file.versionId).toEqual(attached.versionId);
  });
  it("checks the reviewed application, operation, subject, session, account, file, expiry and role", async () => {
    const { d, owner, w, app, review, plan, record, input, run, open } = await setup();
    const approval = await plan();
    await expect(command(d, person(ADA, "member"), { op: "reviewFileAction", ...input })).rejects.toThrow();
    await expect(run({ ...approval, op: "approveFileAction", days: 1 })).rejects.toThrow();
    await expect(run({ ...approval, actor: { person: BOB, workspace: ORG } })).rejects.toThrow();
    await expect(command(d, { ...owner, filesSession: "elsewhere" } as typeof owner, approval)).rejects.toThrow();
    record.epoch = "changed";
    await expect(run(approval)).rejects.toThrow();
    record.epoch = "one";
    const { receipt } = await run(approval);
    const claim = { person: ADA, receipt, action: tool.id };
    for (const other of [owner, appP("notes"), { ...app, orgId: "org_other" }])
      await expect(receivedAppCopy(d, other, claim)).rejects.toMatchObject({ code: "not_found" });
    for (const patch of [{ person: BOB }, { receipt: receipt + "x" }, { action: "other" }, { workspace: ORG }]) {
      await expect(receivedAppCopy(d, app, { ...claim, ...patch })).rejects.toMatchObject({ code: "not_found" });
    }
    record.epoch = "two";
    await expect(open(receipt)).rejects.toThrow();
    record.epoch = "one";
    record.actions.run[0]!.label = "Another label";
    await expect(open(receipt)).rejects.toThrow();
    record.actions.run[0]!.label = tool.label;
    d.filePrincipal = async () => ({ kind: "person", role: "member", personal: false });
    await expect(open(receipt)).rejects.toThrow();
    d.filePrincipal = undefined;
    await review();
    w.clock.t += 600001;
    await expect(run(approval)).rejects.toThrow();
  });
  it("refuses a changed delivery rule and never recreates a removed attachment on replay", async () => {
    const { w, d, owner, app, file, open, plan, run } = await setup();
    const approval = await plan();
    const { receipt } = await run(approval);
    const copy = await open(receipt);
    await trash(d, app, copy.id);
    await expect(open(receipt)).rejects.toThrow();
    await expect(run(approval)).rejects.toThrow();
    expect(w.raw.prepare("SELECT count(*) n FROM file WHERE space_kind='app'").get()).toEqual({ n: 1 });
    expect((await getFile(d, owner, file.id)).file.scan).toBe("clean");
    const waiting = await plan();
    await command(d, owner, { op: "delivery", id: file.id, set: { scope: "readers", revision: 0, actions: ["copy"] } });
    await expect(run(waiting)).rejects.toThrow();
    expect(w.raw.prepare("SELECT count(*) n FROM files_app_receipt").get()).toEqual({ n: 1 });
  });
});
