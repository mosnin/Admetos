import { describe, it, expect } from "vitest";
import type { DeliveryAction, DeliveryReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  share,
  moveFile,
  createFolder,
  readFileText,
  readSigned,
  signedUrl,
  copyFile,
  attachFile,
  readLink,
  readContent,
  writeFile,
  planCopy,
  applyBulkPlan,
  streamSelection,
  zipUrl,
  streamContent,
  readZip,
  search,
  listFolder,
} from "../src/drive.js";
import { browseLink, linkedContent } from "../src/folder-links.js";
import { ADA, BOB, CAROL, agent, world, text, person } from "./harness.js";
async function setup() {
  const w = world(),
    d = w.drive,
    owner = person(ADA, "owner"),
    viewer = person(BOB),
    editor = person(CAROL);
  const space = { kind: "private" as const, userId: ADA };
  const folder = await createFolder(d, owner, { name: "Restricted", parentId: null, space });
  const file = await writeFile(d, owner, {
    name: "Contract.txt",
    bytes: text("Only an excerpt " + "x".repeat(42000)),
    space,
    folderId: folder.id,
  });
  for (const [userId, role] of [
    [BOB, "viewer"],
    [CAROL, "editor"],
  ] as const)
    await share(d, owner, folder.id, { grantee: { kind: "person", userId }, role });
  const get = (p = viewer) => command(d, p, { op: "delivery", id: file.id }) as Promise<DeliveryReplies["delivery"]>;
  const protect = (actions: DeliveryAction[], scope: "readers" | "nonManagers" = "readers", revision = 0, id = folder.id) =>
    command(d, owner, { op: "delivery", id, set: { actions, scope, revision } });
  const rule = (actions: DeliveryAction[], mode: "observe" | "block", extra: { label?: string; value?: string } = {}) =>
    command(d, owner, { op: "createRule", name: "Records", actions, mode, ...extra }) as Promise<DeliveryReplies["createRule"]>;
  const link = async (id = file.id) =>
    (await share(d, owner, id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(d.now() + 3600000).toISOString() }))
      .linkUrl!.split("/")
      .at(-1)!;
  const ref = { id: file.id, version: file.versionId };
  return { ...w, d, owner, viewer, editor, space, folder, file, get, protect, rule, link, ref };
}
describe("file delivery restrictions", () => {
  it("checks the app audience for folder metadata, latest references and pinned versions even for an owner", async () => {
    const { service, owner, folder, file, protect, rule } = await setup();
    const caller = { orgId: owner.orgId, userId: ADA, role: "owner" as const, personal: false };
    expect(await service.get(caller, file.id, "picker")).toMatchObject({ ok: true, value: { pickerAllowed: true } });
    expect(await service.getFolder(caller, folder.id, "picker")).toMatchObject({ ok: true, value: { pickerAllowed: true } });
    await protect(["download"]);
    expect(await service.get(caller, file.id)).toMatchObject({ ok: true, value: { name: file.name, delivery: { denied: [] } } });
    expect(await service.getFolder(caller, folder.id)).toMatchObject({ ok: true, value: { name: folder.name } });
    const denial = { ok: false, code: "forbidden" };
    expect(await service.get(caller, file.id, "picker")).toMatchObject(denial);
    expect(await service.getFolder(caller, folder.id, "picker")).toMatchObject(denial);
    expect(await service.versionAction(caller, file.id, file.versionId, "keep", "notes")).toMatchObject(denial);
    await protect([], "readers", 1);
    expect(await service.get(caller, file.id, "picker")).toMatchObject({ ok: true, value: { pickerAllowed: true } });
    await rule(["apps"], "block");
    expect(await service.get(caller, file.id, "picker")).toMatchObject(denial);
    expect(await service.getFolder(caller, folder.id, "picker")).toMatchObject(denial);
  });
  it("serves bounded previews, denies originals, printing, copies, offline and attachments, and honors separate editor and manager settings", async () => {
    const { d, owner, viewer, editor, folder, file, get, protect, ref } = await setup();
    const into = { folderId: null };
    await expect(
      command(d, editor, { op: "delivery", id: folder.id, set: { actions: ["download"], scope: "readers", revision: 0 } }),
    ).rejects.toThrow();
    await protect(["download", "print"]);
    await expect(protect([])).rejects.toMatchObject({ code: "conflict" });
    expect((await get()).denied).toEqual(expect.arrayContaining(["download", "offline", "print", "copy", "apps"]));
    expect((await get()).inherited).toContain("download");
    const request = { op: "evidence" as const, mode: "highlights" as const, question: "", files: [ref] };
    await expect(command(d, viewer, request)).resolves.toMatchObject({ sources: [], excluded: 1, characters: 0 });
    await expect(command(d, owner, request)).resolves.toMatchObject({ excluded: 0 });
    await expect(command(d, viewer, { op: "deliveryFlags", ids: [file.id] })).resolves.toMatchObject({
      [file.id]: { denied: expect.arrayContaining(["download"]) },
    });
    await expect(command(d, owner, { op: "sharing", id: file.id })).resolves.toMatchObject({
      manager: true,
      audience: expect.arrayContaining(["download", "apps"]),
    });
    await expect(command(d, owner, { op: "agentAccess", id: file.id, agent: "agt_0123456789abcdefghij" })).resolves.toMatchObject({
      canShare: false,
      canPin: false,
      canCopy: false,
    });
    for (const fn of [
      () => readContent(d, viewer, file.id),
      () => streamContent(d, viewer, file.id, { download: true }),
      () => streamContent(d, viewer, file.id, { range: "bytes=0-6" }),
      () => readFileText(d, viewer, file.id, 40),
      () => command(d, viewer, { op: "print", ...ref }),
      () => signedUrl(d, viewer, file.id),
      () => copyFile(d, viewer, file.id, into),
      () => attachFile(d, viewer, file.id, file.versionId, "notes"),
      () => planCopy(d, viewer, { folderId: folder.id, into }),
      () => streamSelection(d, viewer, [folder.id]),
      () => command(d, viewer, { op: "archivePlan", ids: [folder.id], mib: 128 }),
    ])
      await expect(fn()).rejects.toMatchObject({ code: "forbidden" });
    const view = (await command(d, viewer, { op: "protectedView", ...ref })) as DeliveryReplies["protectedView"];
    expect(view.truncated).toBe(true);
    expect(view.text).toHaveLength(32768);
    expect((await get(editor)).denied).toEqual([]);
    expect((await streamContent(d, editor, file.id, {})).status).toBe(200);
    await protect(["download"], "nonManagers", 1);
    await expect(readContent(d, editor, file.id)).rejects.toThrow();
    await expect(moveFile(d, editor, file.id, null)).rejects.toThrow();
    expect((await get(owner)).denied).toEqual([]);
    expect((await readContent(d, owner, file.id)).bytes).toBe(file.bytes);
  });
  it("rechecks existing file, folder and signed links, ZIPs and prepared copies", async () => {
    const { d, viewer, folder, file, protect, link } = await setup();
    const publicFile = await link(),
      publicFolder = await link(folder.id);
    const url = new URL((await signedUrl(d, viewer, file.id)).url);
    const signed = () =>
      readSigned(d, file.id, file.versionId, Number(url.searchParams.get("exp")), url.searchParams.get("d")!, url.searchParams.get("sig")!);
    const zip = new URL((await zipUrl(d, viewer, folder.id)).url);
    const prepared = await planCopy(d, viewer, { folderId: folder.id, into: { folderId: null } });
    expect((await browseLink(d, publicFolder)).items).toHaveLength(1);
    await protect(["download"], "readers", 0, file.id);
    expect((await browseLink(d, publicFolder)).items).toHaveLength(0);
    await expect(linkedContent(d, publicFolder, file.id, { versionId: file.versionId })).rejects.toThrow();
    await expect(readLink(d, publicFile)).rejects.toThrow();
    await expect(signed()).rejects.toThrow();
    const zipped = await readZip(d, zip.pathname.split("/").at(-1)!, Number(zip.searchParams.get("exp")), zip.searchParams.get("sig")!);
    const contents = await new Response(zipped.body).text();
    expect(contents).not.toContain("Only an excerpt");
    const result = await applyBulkPlan(d, viewer, prepared);
    expect(result.skipped.length).toBeGreaterThan(0);
  });
  it("enforces an organization-wide exception only on the named file and only until the expiry", async () => {
    const { d, owner, viewer, editor, rule, folder, file, space, clock, audit } = await setup();
    await rule(["download"], "observe");
    expect((await readContent(d, viewer, file.id)).bytes).toBe(file.bytes);
    expect(audit().at(-1)?.action).toBe("policy.observed");
    const { id } = await rule(["download", "share"], "block");
    await expect(readContent(d, owner, file.id)).rejects.toThrow();
    expect(audit().at(-1)?.action).toBe("policy.denied");
    await expect(share(d, owner, file.id, { grantee: { kind: "person", userId: CAROL }, role: "viewer" })).rejects.toThrow();
    const grant = { op: "exception" as const, rule: id, target: file.id, reason: "Reviewed by legal", hours: 1 };
    await expect(command(d, editor, grant)).rejects.toThrow();
    await command(d, owner, grant);
    expect((await readContent(d, viewer, file.id)).bytes).toBe(file.bytes);
    const second = await writeFile(d, owner, { space, folderId: folder.id, name: "Other", bytes: text("allowed") });
    await expect(readContent(d, owner, second.id)).rejects.toThrow();
    expect(await command(d, owner, { op: "dataRules" })).toMatchObject({ exceptions: [{ target: file.id, reason: grant.reason }] });
    clock.t += 3600001;
    await expect(readContent(d, viewer, file.id)).rejects.toThrow();
    await command(d, owner, { op: "removeRule", id });
    expect((await readContent(d, viewer, file.id)).bytes).toBe(file.bytes);
  });
  it("protects policy labels from removal and resolves descendants, including new agent searches", async () => {
    const { d, owner, editor, rule, file, folder } = await setup();
    const item = await writeFile(d, owner, { name: "Cobalt", bytes: text("Cobalt invoice") });
    const { id } = (await command(d, owner, { op: "defineLabel", name: "Sensitivity", choices: ["Public", "Internal"] })) as { id: string };
    const label = { op: "label" as const, id, value: "Internal", ids: [folder.id, item.id] };
    await command(d, owner, label);
    expect((await search(d, agent(), "Cobalt")).length).toBe(1);
    await rule(["copy", "apps", "external"], "block", { label: id, value: "Internal" });
    await expect(copyFile(d, owner, file.id, { folderId: null })).rejects.toThrow();
    await expect(command(d, editor, { ...label, value: null })).rejects.toThrow();
    await expect(command(d, owner, { op: "deleteLabel", id })).rejects.toThrow();
    expect((await search(d, agent(), "Cobalt")).length).toBe(0);
    expect((await listFolder(d, agent(), {})).files).toHaveLength(0);
    expect((await listFolder(d, editor, {})).files).toHaveLength(1);
    await expect(command(d, editor, { op: "dataRules" })).rejects.toThrow();
  });
  it("keeps inline viewing and printing available when offline is the only denied feature", async () => {
    const { d, viewer, file, protect, ref } = await setup();
    await protect(["offline"]);
    await expect(streamContent(d, viewer, file.id, { offline: true })).rejects.toThrow();
    await expect(command(d, viewer, { op: "print", ...ref })).resolves.toEqual({ ok: true });
    expect((await streamContent(d, viewer, file.id, { download: true })).status).toBe(200);
  });
});
