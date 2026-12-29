import { describe, it, expect, vi } from "vitest";
import { ClientError, type AdmetosClient } from "../src/client/port";
import type { DriveItem } from "../src/client/types";
import { OfflineFiles, offlineLimits } from "../src/lib/offline-files";

const original = "Initial contents";
const bytes = (value: string) => new TextEncoder().encode(value).buffer;
const text = (value: ArrayBuffer) => new TextDecoder().decode(value);
const item = {
  id: "fil_1",
  versionId: "v1",
  name: "Contents.txt",
  kind: "document",
  app: "drive",
  sizeBytes: original.length,
  mediaType: "text/plain",
} as DriveItem;
const actor = { person: "p", workspace: "w" };
const nothing = async () => {};
function make() {
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const acl = { role: "editor", sources: [{ via: "direct", expiresAt: new Date(clock + 3600000).toISOString() }] };
  const viewer = { person: { id: "p" }, workspace: { id: "w" } };
  const detail = { item: { ...item }, versions: [{ id: "v1" }], version: 1 };
  const client = {
    viewer: vi.fn(async () => viewer),
    driveFile: vi.fn(async () => detail),
    files: vi.fn(async () => acl),
    driveRead: vi.fn(async () => bytes(original)),
    driveUsage: vi.fn(async () => ({ quota: 1024, bytes: 80 })),
    driveStartUpload: vi.fn(),
  };
  const manager = new OfflineFiles(client as unknown as AdmetosClient, actor, () => clock);
  return { manager, client, viewer, acl, detail, advance: (ms: number) => (clock += ms) };
}
describe("session offline files", () => {
  it("expires offline files at the earlier session approval deadline, even while disconnected", async () => {
    const { manager, detail, advance } = make();
    Object.assign(detail, { delivery: { denied: [], approvedUntil: "2026-01-01T00:05:00.000Z" } });
    await manager.keep(item, nothing);
    manager.offline();
    advance(300000);
    await expect(manager.open(item.id)).rejects.toThrow();
    expect(manager.snapshot().bytes).toBe(0);
  });
  it("keeps only encrypted buffers and expires the original and unsent edit with its grant", async () => {
    const { manager, advance } = make();
    await manager.keep(item, nothing);
    manager.offline();
    await manager.draft(item.id, "next");
    expect(manager.snapshot().bytes).toBe(original.length + 4 + 2 * 28);
    expect(JSON.stringify(manager.snapshot())).not.toContain(original);
    expect(text(await manager.open(item.id))).toBe("next");
    expect(text(await manager.open(item.id, true))).toBe(original);
    advance(3600000);
    await expect(manager.open(item.id)).rejects.toThrow();
    expect(manager.snapshot()).toMatchObject({ entries: [], bytes: 0 });
  });
  it("expires workspace grants at eight hours and denies oversized or limited entries before reading", async () => {
    const { manager, advance, client, acl } = make();
    acl.sources[0]!.expiresAt = "";
    await expect(manager.keep({ ...item, sizeBytes: offlineLimits.single + 1 }, nothing)).rejects.toThrow();
    await expect(manager.keep({ ...item, limited: "child" }, nothing)).rejects.toThrow();
    expect(client.driveRead).not.toHaveBeenCalled();
    await manager.keep(item, nothing);
    advance(offlineLimits.expiry);
    manager.expire();
    expect(manager.snapshot().entries).toHaveLength(0);
  });
  it("queues structured bytes atomically and protects the original, a newer draft and the storage meter", async () => {
    const { manager, detail, client, advance } = make();
    Object.assign(detail.item, { name: "Worksheet.xlsx", mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    let prepared = false;
    await manager.keep(detail.item, async (allowed) => {
      prepared = allowed;
    });
    expect(prepared).toBe(true);
    manager.offline();
    const rev = () => manager.snapshot().entries[0]!.revision;
    const first = rev(),
      edited = Uint8Array.of(0, 128, 250, 255, 4);
    await manager.draft(item.id, edited.buffer, first);
    expect(manager.snapshot().bytes).toBe(original.length + edited.length + 2 * 28);
    expect(await manager.open(item.id)).toEqual(edited.buffer);
    expect(text(await manager.open(item.id, true))).toBe(original);
    const expected = rev();
    expect(expected).not.toBe(first);
    await expect(manager.draft(item.id, new ArrayBuffer(offlineLimits.office + 1), expected)).rejects.toThrow("limit");
    await expect(manager.draft(item.id, new ArrayBuffer(1), first)).rejects.toThrow("changed");
    expect(() => manager.discard(item.id, first)).toThrow();
    expect(await manager.open(item.id)).toEqual(edited.buffer);
    expect(client.driveStartUpload).not.toHaveBeenCalled();
    const responses = await Promise.allSettled([
      manager.draft(item.id, bytes("one"), expected),
      manager.draft(item.id, bytes("two"), expected),
    ]);
    expect(responses.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await manager.verify();
    await expect(manager.publish(item.id, false, 1024, expected)).rejects.toThrow("changed");
    expect(client.driveStartUpload).not.toHaveBeenCalled();
    manager.discard(item.id, rev());
    expect(manager.snapshot().bytes).toBe(original.length + 28);
    expect(text(await manager.open(item.id))).toBe(original);
    advance(3600001);
    await expect(manager.open(item.id)).rejects.toThrow();
    expect(manager.snapshot().bytes).toBe(0);
  });
  it("removes a queued form if policy or retention no longer permits the pinned revision", async () => {
    for (const denied of ["download", "copy", "offline", "removed"]) {
      const { manager, client, detail } = make();
      detail.item.name = "Registration.pdf";
      await manager.keep(detail.item, nothing);
      await manager.draft(item.id, Uint8Array.of(1, 0, 2, 255).buffer);
      if (denied === "removed") {
        detail.item.versionId = "v2";
        detail.versions = [{ id: "v2" }];
      } else Object.assign(detail, { delivery: { denied: [denied] } });
      await expect(manager.publish(item.id, true, 1024)).rejects.toThrow();
      expect(manager.snapshot().entries).toHaveLength(0);
      expect(client.driveStartUpload).not.toHaveBeenCalled();
    }
  });
  it("drops a revoked copy and locks a transient failure until a successful recheck", async () => {
    const { manager, client } = make();
    await manager.keep(item, nothing);
    client.driveFile.mockRejectedValueOnce(new ClientError("unavailable"));
    await manager.verify();
    expect(manager.snapshot().locked).toBe(true);
    await expect(manager.open(item.id)).rejects.toThrow();
    await manager.verify();
    expect(text(await manager.open(item.id))).toBe(original);
    client.driveFile.mockRejectedValueOnce(new ClientError("not_found"));
    await manager.verify();
    expect(manager.snapshot().entries).toHaveLength(0);
  });
  it("discards a transfer racing an account switch or sign-out", async () => {
    const { manager, client, viewer } = make();
    client.driveRead.mockImplementationOnce(async () => {
      viewer.person.id = "someone";
      return bytes(original);
    });
    await expect(manager.keep(item, nothing)).rejects.toThrow();
    viewer.person.id = "p";
    client.driveRead.mockImplementationOnce(async () => {
      manager.clear();
      return bytes(original);
    });
    await expect(manager.keep(item, nothing)).rejects.toThrow();
    expect(manager.snapshot().entries).toHaveLength(0);
  });
  it.each([true, false])("rechecks the real account root when saving a separate copy (personal %s)", async (personal) => {
    const { manager, viewer, client } = make();
    Object.assign(viewer.workspace, { personal });
    await manager.keep(item, nothing);
    await manager.draft(item.id, "draft");
    client.driveStartUpload.mockRejectedValueOnce(new Error("stop before upload"));
    await expect(manager.publish(item.id, true, 104)).rejects.toThrow("stop before upload");
    expect(client.driveStartUpload).toHaveBeenCalledWith(
      expect.objectContaining({ folder: null, space: personal ? "workspace" : "private", actor }),
    );
    expect(text(await manager.open(item.id))).toBe("draft");
  });
  it("cancels during preparation and never marks an interrupted item ready", async () => {
    const { manager, client } = make();
    const controller = new AbortController();
    await expect(manager.keep(item, async () => controller.abort(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(client.driveRead).not.toHaveBeenCalled();
    const next = new AbortController(),
      source = bytes(original);
    client.driveRead.mockImplementationOnce(async () => {
      next.abort();
      return source;
    });
    await expect(manager.keep(item, nothing, next.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(new Uint8Array(source).every((v) => v === 0)).toBe(true);
    expect(manager.snapshot()).toMatchObject({ bytes: 0, entries: [], pending: undefined });
    await manager.keep(item, nothing);
    expect(text(await manager.open(item.id))).toBe(original);
  });
  it("aborts late reader preparation on sign-out and keeps readers needed by another save", async () => {
    const { manager, detail, client } = make();
    await expect(
      manager.keep(item, async (_, signal) => {
        manager.clear();
        expect(signal.aborted).toBe(true);
      }),
    ).rejects.toThrow();
    expect(client.driveRead).not.toHaveBeenCalled();
    await manager.keep(item, nothing);
    const next = { ...item, id: "fil_second" };
    detail.item = next;
    const release = vi.fn();
    await manager.keep(next, async (_, signal) => {
      manager.onClear(release);
      manager.remove(item.id);
      expect(signal.aborted).toBe(false);
      expect(release).not.toHaveBeenCalled();
    });
    expect(text(await manager.open(next.id))).toBe(original);
    manager.remove(next.id);
    expect(release).toHaveBeenCalledOnce();
  });
  it("rejects a file moved after folder review, even when direct access remains", async () => {
    const { manager, client, detail } = make();
    detail.item.folder = "before";
    const from = { ...detail.item };
    client.driveRead.mockImplementationOnce(async () => {
      detail.item.folder = "after";
      return bytes(original);
    });
    await expect(manager.keep(from, nothing)).rejects.toThrow("changed");
    expect(manager.snapshot()).toMatchObject({ entries: [], bytes: 0 });
  });
  it("rejects partial bytes, write downgrades, rising costs and changed revisions", async () => {
    const { manager, client, detail, acl } = make();
    client.driveRead.mockResolvedValueOnce(bytes("part"));
    await expect(manager.keep(item, nothing)).rejects.toThrow("incomplete");
    await manager.keep(item, nothing);
    await manager.draft(item.id, "draft");
    await expect(manager.publish(item.id, false, 80)).rejects.toThrow("Storage");
    detail.item.versionId = "v2";
    await expect(manager.publish(item.id, false, 105)).rejects.toThrow("conflict");
    expect(manager.snapshot().entries[0]?.newer).toBe(true);
    acl.role = "viewer";
    await manager.verify();
    await expect(manager.draft(item.id, "again")).rejects.toThrow("edit access");
    expect(client.driveStartUpload).not.toHaveBeenCalled();
    expect(text(await manager.open(item.id))).toBe("draft");
  });
});
