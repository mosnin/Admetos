import { describe, it, expect } from "vitest";
import {
  FileProductActions,
  type FileProductInput,
  type FileProductSource,
  type ProductCommand,
  type ProductReplies,
  type ViewerToolReplies,
} from "@admetos/contracts";
import { command } from "../src/commands.js";
import { completeUpload, createFolder, getFile, putPart, share, startUpload, writeFile, trash } from "../src/drive.js";
import { disconnect } from "../src/connections.js";
import { world, person, ADA, ORG, BOB, text } from "./harness.js";
import { sha256Hex } from "../src/util.js";
const origin = "https://clips.example.test",
  actor = { workspace: ORG, person: ADA },
  app = "clips";
const ordinary = { id: "excerpt", label: "Shorter clip", type: "text/plain", extensions: [".txt"], maxBytes: 65536 };
const start = { kind: "form" as const, url: origin + "/designer", purpose: "Prepare a survey", responses: origin + "/responses" };
const form = { ...ordinary, id: "survey", label: "Survey", start };
const tool = {
  id: "cut",
  label: "Edit excerpt",
  types: ["text/plain"],
  purpose: "Save an excerpt",
  url: origin + "/studio",
  access: "read" as const,
  creates: "excerpt",
};
const template = { name: "Clips", app, action: form.id, label: form.label, start };
const space = { kind: "private" as const, userId: ADA };
async function example() {
  const w = world(),
    d = w.drive,
    p = person(ADA);
  const catalog = { name: "Clips", epoch: "21", actions: { create: [form, ordinary], run: [tool] } };
  d.fileTemplates = async () => [template];
  d.fileInstallation = async (org, a, site) => (org === ORG && a === app && site === origin ? catalog : null);
  const run = <T extends ProductCommand>(a: T, user = ADA) => command(d, person(user), a) as Promise<ProductReplies[T["op"]]>;
  const folder = await createFolder(d, p, { name: "Production", parentId: null, space });
  const [card] = await run({ op: "templateCatalog" });
  const launch = { op: "startTemplate" as const, actor, space: "private", folder: folder.id, ...card! };
  async function prepare(material: FileProductInput, action = material.kind === "template" ? form.id : ordinary.id) {
    const source: FileProductSource = { actor, app, origin, request: crypto.randomUUID(), intent: { kind: "create", action } };
    const { installation } = await run({ op: "productInfo", source });
    const preset = await run({ op: "productPreset", source, installation, material });
    const bytes = text("Staged work"),
      name = "Notes.txt";
    const destination = {
      name,
      bytes: bytes.length,
      mediaType: "text/plain",
      sha256: await sha256Hex("Staged work"),
      folder: folder.id,
      space: "private",
    };
    const { approval } = await run({ op: "productDestination", source, installation, destination, material });
    const transfer = async () => {
      const ticket = await startUpload(d, p, {
        name,
        bytes: bytes.length,
        mediaType: "text/plain",
        folderId: folder.id,
        space,
        product: approval,
      });
      await putPart(d, ticket.uploadId, ticket.token, 1, bytes);
      return async () => {
        const saved = await completeUpload(d, ticket.uploadId, ticket.token);
        return run({ op: "productCreated", id: saved.id, approval });
      };
    };
    return { preset, approval, transfer };
  }
  const begin = async () => {
    const { ticket } = await run(launch);
    return { kind: "template" as const, ticket, responseId: "survey_001" };
  };
  async function grant() {
    const file = await writeFile(d, p, { name: "Notes.txt", bytes: text("First"), folderId: folder.id });
    const args = { file: file.id, version: file.versionId, actor, origin, app, action: tool.id };
    const { proof, expires } = (await command(d, p, { op: "reviewFileAction", ...args })) as ViewerToolReplies["reviewFileAction"];
    const { grant } = (await command(d, p, {
      op: "approveFileAction",
      ...args,
      proof,
      expires,
      days: 1,
    })) as ViewerToolReplies["approveFileAction"];
    return { file, material: { kind: "derivative" as const, grant, version: file.versionId } };
  }
  return { w, d, p, folder, launch, run, prepare, begin, catalog, grant };
}
describe("Admetos templates, forms and approved derivatives", () => {
  it("declares safe response pages and pins derivatives to a specific read action", () => {
    expect(FileProductActions.safeParse({ create: [form, ordinary], run: [tool] }).success).toBe(true);
    for (const responses of ["https://other.example/responses", origin + "/answers#key", origin + "/answers?private=x", "not a url"])
      expect(FileProductActions.safeParse({ create: [{ ...form, start: { ...start, responses } }] }).success).toBe(false);
    for (const bad of [
      { ...tool, access: "edit" },
      { ...tool, creates: "missing" },
      { ...tool, creates: form.id },
    ])
      expect(FileProductActions.safeParse({ create: [ordinary, form], run: [bad] }).success).toBe(false);
  });
  it("starts in the chosen folder, publishes once and only returns the response link to its author while installed", async () => {
    const { d, p, folder, run, begin, prepare, catalog } = await example();
    const material = await begin();
    const { preset, transfer } = await prepare(material);
    expect(preset).toMatchObject({
      suggested: { space: "private", folder: folder.id },
      origin: { kind: "form", responses: origin + "/responses/survey_001" },
    });
    const { id, versionId: version } = await (await transfer())();
    expect((await getFile(d, p, id)).file.folderId).toBe(folder.id);
    const read = { op: "productOrigin" as const, id, version };
    expect(await run(read)).toEqual(preset.origin);
    await expect(prepare(material)).rejects.toMatchObject({ code: "not_found" });
    await share(d, p, id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    expect((await run(read, BOB))?.responses).toBeUndefined();
    catalog.epoch = "22";
    expect((await run(read))?.responses).toBeUndefined();
  });
  it("fails closed on a changed form, wrong person, forged return, missing response id or expired launch", async () => {
    const { w, run, launch, begin, catalog, prepare } = await example();
    await expect(run(launch, BOB)).rejects.toMatchObject({ code: "not_found" });
    await expect(run({ ...launch, template: { ...template, label: "Unexpected" } })).rejects.toMatchObject({ code: "not_found" });
    const material = await begin();
    await expect(prepare(material, ordinary.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(prepare({ ...material, responseId: undefined })).rejects.toMatchObject({ code: "not_found" });
    await expect(prepare({ ...material, responseId: "../owner" })).rejects.toMatchObject({ code: "invalid" });
    catalog.epoch = "changed";
    await expect(prepare(material)).rejects.toMatchObject({ code: "not_found" });
    catalog.epoch = "21";
    w.clock.t += 7200001;
    await expect(prepare(material)).rejects.toMatchObject({ code: "not_found" });
  });
  it("publishes an independent derivative pointing to the exact approved revision, hiding unrelated metadata", async () => {
    const { d, p, folder, run, grant, prepare } = await example();
    const { file, material } = await grant();
    await writeFile(d, p, { name: file.name, bytes: text("Revision 2"), folderId: folder.id, replaceFileId: file.id });
    const { preset, transfer } = await prepare(material);
    expect(preset).toMatchObject({
      suggested: { folder: folder.id },
      origin: { kind: "derivative", original: { id: file.id, versionId: file.versionId, version: 1 } },
    });
    const { id, versionId: version } = await (await transfer())();
    expect(id).not.toBe(file.id);
    expect((await getFile(d, p, file.id)).file.version).toBe(2);
    const read = { op: "productOrigin" as const, id, version };
    expect(await run(read)).toEqual(preset.origin);
    await share(d, p, id, { role: "viewer", grantee: { kind: "person", userId: BOB } });
    expect((await run(read, BOB))?.original).toBeUndefined();
    await trash(d, p, file.id);
    expect((await run(read))?.original).toBeUndefined();
  });
  it("cancels publication when a read grant is revoked in flight", async () => {
    const { w, d, p, grant, prepare } = await example(),
      { material } = await grant();
    const publish = await (await prepare(material)).transfer();
    await disconnect(d, p as Extract<typeof p, { kind: "person" }>, material.grant);
    await expect(publish()).rejects.toMatchObject({ code: "not_found" });
    expect(w.raw.prepare("SELECT id FROM file").all()).toHaveLength(1);
    expect(w.raw.prepare("SELECT file_id FROM files_product_result").all()).toHaveLength(0);
    expect(w.usageRow()?.reserved_bytes).toBe(0);
  });
});
