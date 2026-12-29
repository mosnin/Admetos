import { describe, expect, it } from "vitest";
import { command } from "../src/commands.js";
import { writeFile, sweep, trash, usage, share, unshare } from "../src/drive.js";
import { world, person, agent, ADA, BOB, ORG, text } from "./harness.js";
import type { FilesDraft, DraftSummary } from "@admetos/contracts";

function init() {
  const w = world(),
    d = w.drive,
    p = person(ADA, "member"),
    q = person(BOB, "owner");
  const draft: FilesDraft = { id: "drf_" + "a".repeat(32), revision: 0, mode: "markdown", name: "Work.md", space: "private", folder: null };
  const actor = { workspace: ORG, person: ADA };
  const save = (value: string, meta = draft) =>
    command(d, p, { op: "saveDraft", actor, draft: meta, text: value }) as Promise<DraftSummary>;
  const read = { op: "readDraft" as const, id: draft.id, revision: 1 };
  return { ...w, d, p, q, draft, save, read, actor };
}

describe("personal working drafts", () => {
  it("reserves exact UTF-8 bytes, stays separate from files, and releases reservations on discard", async () => {
    const { d, p, save, read, draft, blobs, usageRow } = init();
    const value = "\ufeffnotes 🪁\r\n";
    expect(await save(value)).toMatchObject({ bytes: text(value).length, revision: 1 });
    expect(usageRow()).toMatchObject({ used_bytes: 0, reserved_bytes: text(value).length });
    expect(await command(d, p, read)).toMatchObject({ text: value });
    expect((await d.db.prepare("SELECT COUNT(*) n FROM file").first<{ n: number }>())?.n).toBe(0);
    expect(await save("Revised", { ...draft, revision: 1 })).toMatchObject({ revision: 2, bytes: 7 });
    expect(blobs.objects.size).toBe(1);
    expect(usageRow()?.reserved_bytes).toBe(7);
    await expect(command(d, p, read)).rejects.toMatchObject({ code: "conflict" });
    await expect(command(d, p, { ...read, op: "discardDraft" })).rejects.toMatchObject({ code: "conflict" });
    await command(d, p, { ...read, op: "discardDraft", revision: 2 });
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect(blobs.objects.size).toBe(0);
  });
  it("never exposes private drafts to managers, agents, or the wrong signed-in person", async () => {
    const { d, p, q, draft, save, read, actor } = init();
    await save("secret");
    expect(await command(d, q, { op: "drafts" })).toEqual([]);
    for (const caller of [q, agent()]) await expect(command(d, caller, read)).rejects.toThrow();
    await expect(command(d, p, { op: "saveDraft", actor: { ...actor, person: BOB }, draft, text: "x" })).rejects.toThrow();
    await expect(command(d, q, { ...read, op: "discardDraft" })).rejects.toThrow();
    expect(await command(d, p, read)).toMatchObject({ text: "secret" });
  });
  it("rechecks revocation and reports concurrent replacements without overwriting either side", async () => {
    const { d, p, q, save, read, draft } = init();
    const space = { kind: "private" as const, userId: BOB };
    const f = await writeFile(d, q, { name: "Work.md", space, bytes: text("base") });
    const { shareId } = await share(d, q, f.id, { role: "editor", grantee: { kind: "person", userId: ADA } });
    const meta = { ...draft, source: { file: f.id, version: f.versionId } };
    await save("mine", meta);
    await writeFile(d, q, { name: "Work.md", space, replaceFileId: f.id, bytes: text("theirs") });
    expect(await command(d, p, read)).toMatchObject({ text: "mine", changed: true });
    await unshare(d, q, shareId);
    expect(await command(d, p, { op: "drafts" })).toEqual([]);
    await expect(command(d, p, read)).rejects.toThrow();
    await expect(save("late", { ...meta, revision: 1 })).rejects.toThrow();
    const summary = await command(d, p, { op: "draftStorage" });
    expect(summary).toMatchObject({ available: [], maxItems: 12, unavailable: [{ id: draft.id, revision: 1, bytes: 4 }] });
    expect(JSON.stringify(summary)).not.toContain("Work.md");
    expect(JSON.stringify(summary)).not.toContain(f.id);
    expect(await command(d, q, { op: "draftStorage" })).toMatchObject({ available: [], unavailable: [] });
    await expect(command(d, q, { ...read, op: "discardDraft" })).rejects.toThrow();
    await command(d, p, { ...read, op: "discardDraft" });
    expect(await command(d, p, { op: "draftStorage" })).toMatchObject({ available: [], unavailable: [] });
    await trash(d, q, f.id);
    await expect(command(d, p, read)).rejects.toThrow();
  });
  it("can save immediately after a full set of drafts expires, ahead of object cleanup", async () => {
    const { d, p, save, draft, clock, usageRow } = init();
    const add = (i: number) => save("test", { ...draft, id: "drf_" + i.toString(16).padStart(32, "0") });
    for (let i = 1; i <= 12; i++) await add(i);
    await expect(add(13)).rejects.toMatchObject({ code: "quota_exceeded" });
    expect(usageRow()?.reserved_bytes).toBe(48);
    clock.t += 7 * 86400000 + 1;
    await add(13);
    expect(usageRow()?.reserved_bytes).toBe(4);
    expect(await command(d, p, { op: "draftStorage" })).toMatchObject({ available: [{ name: "Work.md" }], unavailable: [] });
  });
  it("accepts one racing revision and cleans stranded writes, departed users and expired drafts", async () => {
    const { d, p, clock, blobs, save, read, draft, usageRow } = init();
    const race = await Promise.allSettled([save("one"), save("two")]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(blobs.objects.size).toBe(1);
    expect(usageRow()?.reserved_bytes).toBe(3);
    clock.t += 8 * 86400000;
    await expect(command(d, p, read)).rejects.toThrow();
    await sweep(d);
    expect(usageRow()?.reserved_bytes).toBe(0);
    expect(blobs.objects.size).toBe(0);
    await save("test", { ...draft, id: "drf_" + "b".repeat(32) });
    await d.db.prepare("INSERT INTO departed(org_id,user_id,at) VALUES (?,?,?)").bind(ORG, ADA, clock.t).run();
    expect(await command(d, p, { op: "drafts" })).toEqual([]);
    expect(usageRow()?.reserved_bytes).toBe(0);
    await sweep(d);
    expect(blobs.objects.size).toBe(0);
  });
  it("does not damage a previous revision if R2 fails or extra storage would exceed quota", async () => {
    const { d, p, save, read, draft, usageRow, blobs } = init();
    await save("old");
    await d.db.prepare("UPDATE org_usage SET quota_bytes=3 WHERE org_id=?").bind(ORG).run();
    const meta = { ...draft, revision: 1 };
    await expect(save("larger", meta)).rejects.toMatchObject({ code: "quota_exceeded" });
    const put = blobs.put;
    blobs.put = async (...a) => {
      await put(...a);
      throw new Error("Interruption");
    };
    await expect(save("abc", meta)).rejects.toThrow("Interruption");
    expect(await command(d, p, read)).toMatchObject({ text: "old" });
    expect(blobs.objects.size).toBe(1);
    expect(usageRow()?.reserved_bytes).toBe(3);
    expect((await usage(d, p)).reservedBytes).toBe(3);
  });
});
