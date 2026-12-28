import { describe, it, expect } from "vitest";
import { FileProductActions, type FileProductSource, type FilesContext, type ProductCommand, type ProductReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  accessReport,
  createFolder,
  share,
  startUpload,
  putPart,
  completeUpload,
  writeFile,
  renameFile,
  sharingControls,
} from "../src/drive.js";
import { sha256Hex } from "../src/util.js";
import { world, person, ADA, BOB, CAROL, ORG, text } from "./harness.js";

const action = { id: "note", label: "Save note", extensions: [".txt"], type: "text/plain", maxBytes: 1500 };
const actor = { workspace: ORG, person: ADA };
const space = { kind: "private" as const, userId: ADA };
const base = { actor, origin: "https://notes.example.test", app: "notes" };
const members = [BOB, CAROL].map((userId) => ({ userId, role: "member" as const }));
async function fixture() {
  const w = world(),
    d = w.drive,
    me = person(ADA);
  const installation = { name: "Notes", epoch: "1", actions: { share: true as const, create: [action] } };
  d.fileInstallation = async (org, app, origin) => (org === ORG && app === base.app && origin === base.origin ? installation : null);
  const run = <T extends ProductCommand>(a: T, ctx: FilesContext = { members }) => command(d, me, a, ctx) as Promise<ProductReplies[T["op"]]>;
  const folder = await createFolder(d, me, { space, parentId: null, name: "Work" });
  return { w, d, me, run, folder, installation };
}
async function creating(content = "River") {
  const f = await fixture();
  const source: FileProductSource = { ...base, request: crypto.randomUUID(), intent: { kind: "create", action: "note" } };
  const info = await f.run({ op: "productInfo", source });
  const destination = {
    space: "private",
    folder: f.folder.id,
    name: "Note.txt",
    mediaType: "text/plain",
    bytes: text(content).length,
    sha256: await sha256Hex(content),
  };
  const request = { op: "productDestination" as const, source, installation: info.installation, destination };
  const review = await f.run(request);
  const input = {
    name: destination.name,
    bytes: destination.bytes,
    mediaType: destination.mediaType,
    folderId: f.folder.id,
    space,
    product: review.approval,
    resumable: true,
  };
  async function transfer(value = content) {
    const ticket = await startUpload(f.d, f.me, input);
    await putPart(f.d, ticket.uploadId, ticket.token, 1, text(value));
    return () => completeUpload(f.d, ticket.uploadId, ticket.token);
  }
  return { ...f, source, request, input, review, transfer };
}
async function sharing() {
  const f = await fixture();
  const file = await writeFile(f.d, f.me, { folderId: f.folder.id, name: "Notes.txt", bytes: text("Paper") });
  const source: FileProductSource = { ...base, request: crypto.randomUUID(), intent: { kind: "share" } };
  const info = await f.run({ op: "productInfo", source });
  const request = {
    op: "productShare" as const,
    source,
    installation: info.installation,
    id: file.id,
    recipients: [
      { userId: BOB, role: "commenter" as const },
      { userId: CAROL, role: "viewer" as const },
    ],
  };
  return { ...f, file, request };
}
describe("Installed product actions", () => {
  it("validates manifest actions with exact limits, extensions, media type and no script", () => {
    for (const item of [
      { ...action, type: "text/*" },
      { ...action, url: "https://other" },
      { ...action, maxBytes: -1 },
      { ...action, extensions: ["txt"] },
      { ...action, label: "A\u202eevil" },
    ]) {
      expect(FileProductActions.safeParse({ create: [item] }).success).toBe(false);
    }
    expect(FileProductActions.safeParse({ create: [action, action] }).success).toBe(false);
    expect(FileProductActions.safeParse({}).success).toBe(false);
  });
  it("accepts a reviewed save once, with no implicit app access or exposure of the parent", async () => {
    const { w, run, transfer, review, input, me, d } = await creating();
    expect(review).toMatchObject({ audience: "Only you", place: "Work", access: [] });
    const finish = await transfer();
    await expect(startUpload(d, me, input)).rejects.toMatchObject({ code: "conflict" });
    const file = await finish();
    const receipt = await run({ op: "productCreated", approval: review.approval, id: file.id });
    expect(receipt).toEqual({
      id: file.id,
      urn: file.urn,
      name: "Note.txt",
      tracking: "latest",
      versionId: file.versionId,
      workspace: ORG,
      mediaType: "text/plain",
      bytes: 5,
    });
    expect(w.audit().filter((r) => r.action === "product.created")).toHaveLength(1);
    expect(w.raw.prepare("SELECT web_resume FROM upload WHERE file_id=?").get(file.id)).toMatchObject({ web_resume: 0 });
    expect(w.usageRow()).toMatchObject({ used_bytes: 5, reserved_bytes: 0 });
    await share(d, me, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await expect(run({ op: "productCreated", approval: review.approval, id: file.id })).rejects.toMatchObject({ code: "conflict" });
  });
  it("refuses account, origin, epoch, type, request, folder and byte substitutions", async () => {
    const { run, request, w, source, me, d, transfer, input, installation } = await creating();
    for (const change of [
      { origin: base.origin + ".evil" },
      { actor: { ...actor, person: BOB } },
      { intent: { kind: "create" as const, action: "unknown" } },
    ])
      await expect(run({ op: "productInfo", source: { ...source, ...change } })).rejects.toThrow();
    for (const change of [{ name: "Note.exe" }, { mediaType: "text/html" }, { bytes: 1501 }]) {
      await expect(run({ ...request, destination: { ...request.destination, ...change } })).rejects.toMatchObject({ code: "invalid" });
    }
    for (const change of [
      { name: "Other.txt" },
      { folderId: null },
      { replaceFileId: "fil_0000000000000000" },
      { product: { ...input.product, source: { ...source, request: crypto.randomUUID() } } },
    ])
      await expect(startUpload(d, me, { ...input, ...change })).rejects.toThrow();
    const finish = await transfer("Other");
    await expect(finish()).rejects.toMatchObject({ code: "conflict" });
    installation.epoch = "2";
    await expect(run(request)).rejects.toMatchObject({ code: "conflict" });
    expect(w.usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
  });
  it.each(["audience", "install", "expiration", "content type", "atomic"])(
    "cancels pending publication after a change to %s",
    async (change) => {
      const { w, d, me, folder, transfer, installation } = await creating(change === "content type" ? "<html>hi" : "River");
      const finish = await transfer();
      if (change === "audience") await share(d, me, folder.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
      if (change === "install") installation.epoch = "updated";
      if (change === "expiration") w.clock.t += 31 * 60000;
      if (change === "atomic")
        w.raw.exec(
          `CREATE TRIGGER change_access INSTEAD OF INSERT ON files_product_guard BEGIN SELECT RAISE(ABORT,'files_product_changed'); END`,
        );
      await expect(finish()).rejects.toMatchObject({ code: "conflict" });
      expect(w.usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
      expect(w.audit().some((r) => r.action === "product.created")).toBe(false);
    },
  );
  it("checks a real member list, confirms and upgrades only the people without sufficient access, preserving expiry", async () => {
    const { run, me, d, request, file, w } = await sharing();
    const expiresAt = new Date(d.now() + 30000).toISOString();
    await share(d, me, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer", expiresAt });
    await share(d, me, file.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    await expect(run(request, { members: [members[0]!] })).rejects.toMatchObject({ code: "not_found" });
    const plan = await run(request);
    expect(plan.recipients).toEqual([
      { userId: BOB, role: "commenter", current: "viewer", expiresAt, change: true },
      { userId: CAROL, role: "viewer", current: "editor", change: false },
    ]);
    expect((await accessReport(d, me, file.id, members[0])).role).toBe("viewer");
    await expect(run({ ...request, recipients: request.recipients.slice(0, 1), confirm: plan.confirm })).rejects.toMatchObject({
      code: "conflict",
    });
    expect((await run({ ...request, confirm: plan.confirm })).status).toBe("granted");
    expect((await accessReport(d, me, file.id, members[0])).role).toBe("commenter");
    expect((await accessReport(d, me, file.id, members[1])).role).toBe("editor");
    const repeat = await run(request);
    expect((await run({ ...request, confirm: repeat.confirm })).status).toBe("unchanged");
    w.clock.t += 31000;
    expect((await accessReport(d, me, file.id, members[0])).role).toBe("none");
  });
  it("cannot create a partial share when a member, permission, version or statement changed", async () => {
    const { run, request, me, d, file, w, installation } = await sharing();
    const plan = await run(request);
    const apply = { ...request, confirm: plan.confirm };
    await expect(run(apply, { members: [] })).rejects.toMatchObject({ code: "not_found" });
    installation.epoch = "other";
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    installation.epoch = "1";
    await sharingControls(d, me, file.id, false);
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    await renameFile(d, me, file.id, "Other.txt");
    await expect(run(apply)).rejects.toMatchObject({ code: "conflict" });
    const next = await run(request);
    w.raw.exec(
      `CREATE TRIGGER interrupt BEFORE INSERT ON share WHEN NEW.grantee_id='${CAROL}' BEGIN SELECT RAISE(ABORT,'files_product_changed'); END`,
    );
    await expect(run({ ...apply, confirm: next.confirm })).rejects.toMatchObject({ code: "conflict" });
    expect((await accessReport(d, me, file.id, members[0])).role).toBe("none");
    expect(w.audit().some((r) => r.action === "file.shared")).toBe(false);
    w.raw.exec("DROP TRIGGER interrupt");
    expect((await run({ ...apply, confirm: next.confirm })).status).toBe("granted");
    expect((await accessReport(d, me, file.id, members[1])).role).toBe("viewer");
  });
});
