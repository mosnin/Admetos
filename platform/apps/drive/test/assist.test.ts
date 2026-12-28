import { describe, it, expect } from "vitest";
import type { AssistCommand, AssistReplies, FilesLabel } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { sensitiveMarker } from "../src/assist.js";
import { createFolder, writeFile, share, unshare, getFile, applyBulkPlan, renameFolder, trash, purge } from "../src/drive.js";
import { ADA, BOB, CAROL, world, person, text } from "./harness.js";
const owner = person(ADA, "owner"),
  member = person(BOB);
async function setup(privateFile = false) {
  const w = world(),
    d = w.drive;
  const space = privateFile ? { kind: "private" as const, userId: ADA } : { kind: "workspace" as const };
  const folder = (name: string) => createFolder(d, owner, { name, parentId: null, space });
  const to = await folder("Canopy");
  const f = await writeFile(d, owner, {
    space,
    name: "Canopy notes.txt",
    bytes: text("CONFIDENTIAL\nField visit on Friday. Patient ID: EXAMPLE-1234"),
  });
  const ref = { id: f.id, version: f.versionId };
  const run = async <T extends AssistCommand>(p: typeof owner, a: T) => (await command(d, p, a)) as AssistReplies[T["op"]];
  const suggest = (p = owner, folderName?: string) => run(p, { op: "suggestMoves", files: [ref], ...(folderName ? { folderName } : {}) });
  const apply = async () => {
    const row = (await suggest()).items[0]!.move!;
    return applyBulkPlan(d, owner, row);
  };
  const label = ((await command(d, owner, { op: "defineLabel", name: "Sensitivity", choices: ["Confidential", "Internal"] })) as FilesLabel).id;
  const labels = (p = member) => run(p, { op: "suggestLabels", label, files: [ref] });
  const review = { op: "reviewLabel" as const, ...ref, label, previous: null };
  const grant = (userId = BOB) => share(d, owner, to.id, { grantee: { kind: "person", userId }, role: "viewer" });
  return { ...w, d, folder, to, ref, f, run, suggest, apply, label, labels, review, grant };
}
describe("reviewed suggestions", () => {
  it("allows exact or explained matches and skips ambiguous, missing or unchanged items", async () => {
    const { d, folder, to, ref, f, run, suggest, apply } = await setup();
    expect((await suggest()).items[0]).toMatchObject({ ...ref, move: { folder: to.id, confidence: "high", add: [], remove: [] } });
    expect((await suggest(owner, "canopy")).items[0]?.move?.confidence).toBe("exact");
    const result = await apply();
    expect(result.applied).toHaveLength(1);
    expect((await getFile(d, owner, f.id)).file.folderId).toBe(to.id);
    expect((await suggest()).items[0]?.move).toBeUndefined();
    expect((await applyBulkPlan(d, owner, result.undo)).applied).toHaveLength(1);
    expect((await getFile(d, owner, f.id)).file.folderId).toBeNull();
    await folder("canopy");
    expect((await suggest()).items[0]?.move).toBeUndefined();
    await expect(run(owner, { op: "suggestMoves", files: [ref, ref] })).rejects.toThrow();
  });
  it("binds the exact inherited exposure to apply AND undo, without leaking other users’ private folders", async () => {
    const { d, f, grant, suggest, apply } = await setup(true);
    await grant();
    expect((await suggest(member)).items[0]?.move).toBeUndefined();
    const move = (await suggest()).items[0]!.move!;
    expect(move.add).toEqual([{ kind: "person", role: "viewer", count: 1 }]);
    expect(JSON.stringify(move)).not.toContain(BOB);
    const extra = await grant(CAROL);
    expect((await applyBulkPlan(d, owner, move)).skipped).toHaveLength(1);
    await expect(getFile(d, member, f.id)).rejects.toThrow();
    const result = await apply();
    expect(result.applied).toHaveLength(1);
    expect((await getFile(d, member, f.id)).file.name).toBe(f.name);
    await unshare(d, owner, extra.shareId);
    expect((await applyBulkPlan(d, owner, result.undo)).skipped).toHaveLength(1);
  });
  it("blocks renamed targets and handles ordinary editor restrictions", async () => {
    const { d, to, f, suggest, labels } = await setup();
    const planned = (await suggest()).items[0]!.move!;
    await renameFolder(d, owner, to.id, "Another location");
    expect((await applyBulkPlan(d, owner, planned)).skipped).toHaveLength(1);
    await command(d, owner, { op: "delivery", id: f.id, set: { scope: "nonManagers", actions: ["copy"], revision: 0 } });
    expect((await labels()).items[0]?.result).toBeUndefined();
  });
  it("keeps detection read-only, shows explanations without values and compares versions on accept and undo", async () => {
    const { d, labels, review, run, raw, f } = await setup();
    const found = await labels();
    expect(found.items[0]).toMatchObject({ reason: "Confidentiality notice", result: { confidence: "high", previous: null } });
    expect(JSON.stringify(found)).not.toContain("EXAMPLE-1234");
    expect(raw.prepare("SELECT * FROM file_assignment").get()).toBeUndefined();
    const set = { ...review, choice: { kind: "apply" as const, value: "Internal" } };
    const { at } = await run(member, set);
    expect((await labels()).items[0]?.result?.previous).toBe("Internal");
    await expect(run(member, set)).rejects.toThrow();
    const undo = { ...review, previous: "Internal", choice: { kind: "undo" as const, value: null, at } };
    await run(member, undo);
    expect((await labels()).items[0]?.result?.previous).toBeNull();
    await run(owner, set);
    await expect(run(member, undo)).rejects.toThrow();
    await writeFile(d, owner, { name: f.name, replaceFileId: f.id, bytes: text("Another version") });
    await expect(run(owner, undo)).rejects.toThrow();
    expect((await labels()).items[0]?.result).toBeUndefined();
  });
  it("permits personal dismissals and appeals while enforcing protected labels and current manager access", async () => {
    const { d, f, label, run, labels, review, ref, raw } = await setup();
    await run(member, { ...review, choice: { kind: "dismiss" } });
    expect((await labels()).items[0]?.result?.dismissed).toBe(true);
    expect((await labels(owner)).items[0]?.result?.dismissed).toBe(false);
    await command(d, owner, { op: "createRule", name: "Sensitive", actions: ["print"], label, value: "Confidential", mode: "block" });
    expect((await labels()).items[0]?.result?.protected).toBe(true);
    await expect(run(member, { ...review, choice: { kind: "apply", value: "Confidential" } })).rejects.toThrow();
    await run(member, { ...review, choice: { kind: "appeal" } });
    await expect(run(member, { op: "classificationReview" })).rejects.toThrow();
    const data = await run(owner, { op: "classificationReview" });
    expect(data.items).toMatchObject([{ ...ref, by: BOB, current: true }]);
    await run(owner, { op: "closeClassification", ...ref, label, by: BOB });
    expect((await run(owner, { op: "classificationReview" })).items).toHaveLength(0);
    await trash(d, owner, f.id);
    await purge(d, owner, f.id);
    expect(raw.prepare("SELECT * FROM files_classification_review").get()).toBeUndefined();
  });
  it("measures a synthetic positive and negative set without returning content", () => {
    const positive = [
      "CONFIDENTIAL",
      "Company confidential — plan",
      "SSN 000-12-0000",
      "passport number: A1231231",
      "Tax ID: 1234567",
      "card number 0000 0000 0000 0000",
      "account number = 000100200300",
      "medical record number: 123456",
      "Patient ID AB-3344",
      "client_secret: test000000001",
    ];
    const benign = [
      "A new passport photo",
      "Use confidential data sparingly",
      "Order #1234567890",
      "1234 5678 1234 5678",
      "Mail user@example.test",
      "Approve the card number field",
      "API_KEY=YOUR_KEY_GOES_HERE",
      "Patient rehabilitation",
      "Example documents",
      "National ID document",
      "ssn: redacted",
      "Account number omitted",
      "These notes mention a password.",
      "Tax ID field",
      "1000000000000000",
      "A social security number.",
      "password=null",
      "my_client_secret is stored elsewhere",
      "SSN: abc",
      "See memo",
    ];
    expect(positive.filter((t) => !sensitiveMarker(t))).toEqual([]);
    expect(benign.filter((t) => !!sensitiveMarker(t))).toEqual([]);
  });
});
