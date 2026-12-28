import { describe, expect, it } from "vitest";
import { appMayFinish, selectedUpload, selectedFile, selectionChanges, selectedContent } from "../src/connections.js";
import {
  completeUpload,
  putPart,
  getFile,
  writeFile,
  versionAction,
  trash,
  restore,
  applyAccountsEvent,
  sweep,
  limitedFolder,
} from "../src/drive.js";
import { command } from "../src/commands.js";
import { person, world, ADA, BOB, ORG, OTHER_ORG, appP, text, http } from "./harness.js";
import type { GrantedFile } from "@admetos/contracts";

async function setup() {
  const w = world(),
    d = w.drive;
  const actor = person(ADA, "owner"),
    app = appP("notes");
  const input = { app: { id: "notes", origin: "https://notes.test" } };
  let epoch: string | null = "epoch1";
  d.fileInstallation = async (org, product, site) =>
    epoch && product === "notes" && site === "https://notes.test" && org === ORG ? { name: "Notes", epoch } : null;
  const f = await writeFile(d, actor, { name: "Selected.md", space: { kind: "private", userId: ADA }, bytes: text("First") });
  const other = await writeFile(d, actor, { name: "Hidden.md", space: { kind: "private", userId: ADA }, bytes: text("Hidden") });
  const action = { op: "connect" as const, id: f.id, version: f.versionId, action: "read" as const, tracking: "keep" as const, days: 7 };
  const allow = (access: "read" | "edit" = "read", tracking: "keep" | "latest" = "keep") =>
    command(d, actor, { ...action, action: access, tracking }, input) as Promise<GrantedFile>;
  const revoke = (id: string) => command(d, actor, { op: "disconnect", id });
  return {
    ...w,
    d,
    actor,
    app,
    input,
    f,
    other,
    allow,
    revoke,
    action,
    install: (e: string | null) => {
      epoch = e;
    },
  };
}
describe("file-bound app grants", () => {
  it("uses a live installation on every range and confines a kept selection to one revision", async () => {
    const { d, actor, app, action, allow, f, other, install } = await setup();
    await expect(command(d, actor, action)).rejects.toThrow();
    const g = await allow(),
      id = g.grant.id;
    await expect(getFile(d, app, f.id)).rejects.toThrow();
    await expect(getFile(d, app, other.id)).rejects.toThrow();
    await expect(selectedFile(d, appP("other"), id)).rejects.toThrow();
    await expect(selectedFile(d, appP("notes", OTHER_ORG), id)).rejects.toThrow();
    await expect(selectedFile(d, actor, id)).rejects.toThrow();
    expect((await selectedFile(d, app, id)).file).toMatchObject({ id: f.id, versionId: f.versionId, tracking: "keep" });
    const second = await writeFile(d, actor, { name: f.name, replaceFileId: f.id, bytes: text("Second") });
    expect(await (await selectedContent(d, app, id, { range: "bytes=1-3" })).text()).toBe("irs");
    await expect(selectedContent(d, app, id, { versionId: second.versionId })).rejects.toThrow();
    await expect(selectedUpload(d, app, id, { version: second.versionId, bytes: 1 })).rejects.toThrow();
    await expect(versionAction(d, actor, f.id, f.versionId, "release")).rejects.toThrow(/app access/);
    install(null);
    await expect(selectedContent(d, app, id, {})).rejects.toThrow();
    install("epoch2");
    await expect(selectedFile(d, app, id)).rejects.toThrow();
    expect((await selectionChanges(d, app, "0")).changes).toEqual([]);
  });
  it("limits save-back to the reviewed version and checks permission at publication", async () => {
    const { d, actor, app, allow, f, revoke, usageRow } = await setup();
    await expect(allow("edit", "keep")).rejects.toThrow();
    const {
      grant: { id },
    } = await allow("edit", "latest");
    const before = await selectionChanges(d, app, "0");
    const start = async (version: string) => {
      const t = await selectedUpload(d, app, id, { version, bytes: 4 });
      await putPart(d, t.uploadId, t.token, 1, text("Next"));
      return () => completeUpload(d, t.uploadId, t.token);
    };
    const complete = await start(f.versionId);
    const next = await complete();
    expect(next.id).toBe(f.id);
    expect(next.versionId).not.toBe(f.versionId);
    expect(await (await selectedContent(d, app, id, {})).text()).toBe("Next");
    await expect(start(f.versionId)).rejects.toThrow(/changed/);
    const changed = await selectionChanges(d, app, before.cursor);
    expect(changed.changes[0]?.kind).toBe("changed");
    expect(await selectionChanges(d, app, before.cursor)).toEqual(changed);
    const later = await start(next.versionId);
    await expect(command(d, person(BOB), { op: "disconnect", id })).rejects.toThrow();
    await revoke(id);
    expect(await appMayFinish(d, id, ORG, "notes", f.id)).toBe(false);
    await expect(later()).rejects.toThrow();
    await expect(complete()).rejects.toThrow();
    expect((await getFile(d, actor, f.id)).file.versionId).toBe(next.versionId);
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect((await selectionChanges(d, app, changed.cursor)).changes).toMatchObject([{ grant: id, kind: "removed" }]);
    await expect(selectedFile(d, app, id)).rejects.toThrow();
  });
  it("serves a minimal selection to a verified machine token over HTTP", async () => {
    const w = await setup(),
      h = await http(w);
    const {
      grant: { id },
    } = await w.allow("edit", "latest");
    const selected = "/v1/selections/" + id;
    const machine = await h.appToken("notes");
    const get = (path: string, token = machine, range?: string) =>
      h.req(path, { headers: { authorization: "Bearer " + token, ...(range ? { range } : {}) } });
    expect((await get(selected, await h.appToken("other"))).status).toBe(404);
    expect((await get(selected, await h.personToken(ADA))).status).toBe(404);
    expect((await get("/v1/files/" + w.f.id)).status).toBe(404);
    const meta = await (await get(selected)).json();
    expect(meta).toMatchObject({ file: { name: w.f.name, grant: { id } } });
    expect(JSON.stringify(meta)).not.toContain("object_key");
    const part = await get(selected + "/content", machine, "bytes=1-3");
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("irs");
    expect((await get("/v1/selections?cursor=0")).status).toBe(200);
    expect((await get("/v1/selections?cursor=-1")).status).toBe(404);
    await w.revoke(id);
    expect((await get(selected + "/content")).status).toBe(404);
  });
  it("hides trash, expires without waiting for a sweep and stops data after departure", async () => {
    const { d, actor, app, f, allow, clock } = await setup();
    const grant = await allow("read", "latest");
    await trash(d, actor, f.id);
    await expect(selectedFile(d, app, grant.grant.id)).rejects.toThrow();
    await restore(d, actor, f.id);
    clock.t += 7 * 86400000;
    await expect(selectedFile(d, app, grant.grant.id)).rejects.toThrow();
    await sweep(d);
    expect(await command(d, actor, { op: "apps" })).toEqual([]);
    const other = await allow("edit", "latest");
    expect(await command(d, actor, { op: "apps" })).toMatchObject([{ grant: { id: other.grant.id } }]);
    await applyAccountsEvent(d, {
      id: "evt_removal",
      source: "adm://accounts",
      type: "com.admetos.accounts.installation.removed",
      orgid: ORG,
      data: { org: ORG, appId: "notes", installationId: "ins_1234567890", by: ADA },
    });
    await expect(selectedFile(d, app, other.grant.id)).rejects.toThrow();
  });
  it("never issues a direct grant to private limited content", async () => {
    const { d, actor, input, action } = await setup();
    const root = await limitedFolder(d, actor, "workspace", "Private");
    const f = await writeFile(d, actor, { folderId: root.id, name: "Limited", bytes: text("x") });
    await expect(command(d, actor, { ...action, id: f.id, version: f.versionId }, input)).rejects.toThrow();
  });
});
