import { it, describe, expect } from "vitest";
import { command } from "../src/commands.js";
import { writeFile, share, unshare, trash } from "../src/drive.js";
import { ADA, BOB, ORG, person, text, world } from "./harness.js";
async function setup() {
  const w = world(),
    d = w.drive;
  const owner = person(ADA, "owner"),
    other = person(BOB);
  const input = { space: { kind: "private" as const, userId: ADA }, name: "Record.ogg", bytes: text("OggSOpus") };
  const file = await writeFile(d, owner, input);
  const ref = { id: file.id, version: file.versionId };
  const view = { op: "captions" as const, ...ref };
  const at = { op: "position" as const, ...ref };
  const track = {
    label: "English",
    cues: [
      { start: 2500, end: 4200, text: "The waterfall is nearby" },
      { start: 5020, end: 12000, text: "Clouds clear at noon" },
    ],
  };
  const update = { op: "updateTrack" as const, language: "en", revision: 0, ...ref, track };
  const search = async (userId: string, query: string) => {
    const result = await w.service.library({ userId, role: "member", orgId: ORG, personal: false }, { view: "search", query });
    if (!result.ok) throw new Error(result.code);
    return result.value;
  };
  const grant = async () => (await share(d, owner, file.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" })).shareId;
  return { ...w, d, owner, other, ref, view, at, track, update, input, search, grant };
}
describe("captions and personal reading state", () => {
  it("searches only accessible captions on the active version and provides a jump", async () => {
    const { d, owner, other, update, search, grant, view, input, ref, audit } = await setup();
    expect(await command(d, owner, update)).toMatchObject({ revision: 1 });
    expect(audit().at(-1)?.action).toBe("file.captioned");
    expect((await search(ADA, "waterfall")).moments?.[ref.id]).toEqual({ timeMs: 2500, language: "en" });
    expect((await search(BOB, "waterfall")).files).toHaveLength(0);
    await expect(command(d, other, view)).rejects.toThrow();
    const id = await grant();
    expect((await search(BOB, "clouds")).snippets?.[ref.id]).toContain("0:05 · Clouds");
    await expect(command(d, other, update)).rejects.toMatchObject({ code: "forbidden" });
    await unshare(d, owner, id);
    expect((await search(BOB, "clouds")).files).toHaveLength(0);
    await writeFile(d, owner, { ...input, replaceFileId: ref.id, bytes: text("OggSOpus updated") });
    expect((await search(ADA, "waterfall")).files).toHaveLength(0);
    expect(await command(d, owner, view)).toHaveLength(1);
    await expect(command(d, owner, { ...update, revision: 1 })).rejects.toMatchObject({ code: "forbidden" });
  });
  it("checks access, export restrictions and the exact saved caption edit before WebVTT export", async () => {
    const { d, owner, other, ref, update, view, grant } = await setup();
    const link = await grant();
    const { stamp } = (await command(d, owner, update)) as { stamp: string };
    const target = { kind: "captions" as const, language: "en", revision: 1, stamp };
    const check = { op: "exportPreview" as const, ...ref, target };
    expect(await command(d, other, check)).toEqual({ ok: true });
    await expect(command(d, other, { ...check, target: { ...target, language: "fr" } })).rejects.toMatchObject({ code: "conflict" });
    await command(d, owner, { ...update, stamp, revision: 1, track: null });
    const second = (await command(d, owner, update)) as { stamp: string };
    const latest = { ...check, target: { ...target, stamp: second.stamp } };
    await expect(command(d, other, check)).rejects.toMatchObject({ code: "conflict" });
    await command(d, owner, { op: "delivery", id: ref.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
    expect(await command(d, other, view)).toHaveLength(1);
    await expect(command(d, other, latest)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "delivery", id: ref.id, set: { actions: ["download"], scope: "readers", revision: 1 } });
    await expect(command(d, other, view)).rejects.toMatchObject({ code: "forbidden" });
    expect(await command(d, owner, latest)).toEqual({ ok: true });
    await unshare(d, owner, link);
    await expect(command(d, other, latest)).rejects.toMatchObject({ code: "not_found" });
  });
  it("rejects stale edits, wrong versions, out-of-order cues and deletes search terms", async () => {
    const { d, owner, update, search, view, track, ref } = await setup();
    await expect(command(d, owner, { ...update, track: { ...track, cues: track.cues.slice().reverse() } })).rejects.toThrow();
    await expect(command(d, owner, { ...update, version: "ver_" + "x".repeat(32) })).rejects.toThrow();
    const first = (await command(d, owner, update)) as { stamp: string };
    expect(first.stamp).toMatch(/^[0-9a-f]{32}$/);
    await expect(command(d, owner, update)).rejects.toMatchObject({ code: "conflict" });
    const next = { label: "Corrections", cues: [{ start: 0, end: 10000, text: "Pond" }] };
    const second = (await command(d, owner, { ...update, revision: 1, stamp: first.stamp, track: next })) as { stamp: string };
    expect(second.stamp).not.toBe(first.stamp);
    expect((await search(ADA, "waterfall")).files).toHaveLength(0);
    expect((await search(ADA, "pond")).moments?.[ref.id]).toEqual({ timeMs: 0, language: "en" });
    await command(d, owner, { ...update, revision: 2, stamp: second.stamp, track: null });
    expect(await command(d, owner, view)).toEqual([]);
    expect((await search(ADA, "pond")).files).toHaveLength(0);
  });
  it("preserves a replacement when an editor still has its predecessor at the same revision", async () => {
    const { d, raw, owner, update, view, ref } = await setup();
    const first = (await command(d, owner, update)) as { stamp: string };
    const remove = { ...update, revision: 1, stamp: first.stamp, track: null };
    await command(d, owner, remove);
    const second = (await command(d, owner, update)) as { stamp: string };
    expect(first.stamp).not.toBe(second.stamp);
    await expect(command(d, owner, remove)).rejects.toMatchObject({ code: "conflict" });
    await expect(command(d, owner, { ...remove, track: update.track })).rejects.toMatchObject({ code: "conflict" });
    await expect(command(d, owner, { ...update, revision: 1 })).rejects.toMatchObject({ code: "conflict" });
    expect(await command(d, owner, view)).toMatchObject([{ stamp: second.stamp, revision: 1 }]);
    raw.prepare("UPDATE files_track SET stamp='legacy' WHERE version_id=?").run(ref.version);
    expect(await command(d, owner, { ...update, revision: 1, stamp: "legacy" })).toMatchObject({
      stamp: expect.stringMatching(/^[0-9a-f]{32}$/),
      revision: 2,
    });
  });
  it("keeps progress private, clears it, and stops reading on Trash or expiration", async () => {
    const { d, owner, other, at, grant, ref, clock, audit } = await setup();
    await grant();
    const events = audit().length;
    const position = { kind: "time" as const, value: 2308 };
    await command(d, owner, { ...at, position });
    expect(await command(d, owner, at)).toEqual(position);
    expect(await command(d, other, at)).toBeNull();
    expect(audit()).toHaveLength(events);
    await command(d, owner, { ...at, position: null });
    expect(await command(d, owner, at)).toBeNull();
    await command(d, owner, { ...at, position });
    clock.t += 91 * 86400000;
    expect(await command(d, owner, at)).toBeNull();
    await trash(d, owner, ref.id);
    await expect(command(d, owner, at)).rejects.toThrow();
  });
});
