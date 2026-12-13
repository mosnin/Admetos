// Drive through the client port: the http adapter's requests, the upload orchestrator (parts, retries,
// resuming, cancelling) and the fake's in-memory Drive the previews and screen tests run on.
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError } from "../src/client/port";
import { uploadFile } from "../src/lib/upload";
import { driveKey } from "../src/pages/drive";

const MiB = 1024 * 1024;
const blob = (size: number, name = "big.bin") => Object.assign(new Blob([new Uint8Array(size)]), { name });
const noWait = () => Promise.resolve();

describe("the http adapter for Drive", () => {
  it("sends parts as raw bytes and maps Drive's refusals to codes", async () => {
    const seen: { url: string; method: string; type: string | null; body: unknown }[] = [];
    let status = 200;
    let answer: unknown = { n: 1 };
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      seen.push({ url, method: init.method ?? "GET", type: new Headers(init.headers).get("content-type"), body: init.body });
      return new Response(JSON.stringify(answer), { status });
    }) as typeof fetch;
    const c = httpClient(fetcher);
    await c.driveSendPart("h.x", 2, new Blob(["abc"]));
    expect(seen[0]).toMatchObject({ url: "/api/drive/uploads/h.x/parts/2", method: "POST", type: "application/octet-stream" });
    expect(seen[0]!.body).toBeInstanceOf(Blob);
    answer = { folder: null, items: [], path: [] };
    await c.drive({ folder: "fld_1" });
    await c.drive({ space: "private" });
    await c.drive({ trash: true });
    expect(seen.slice(1).map((s) => s.url)).toEqual(["/api/drive?folder=fld_1", "/api/drive?space=private", "/api/drive?trash=1"]);
    for (const [s, error, code] of [
      [413, "full", "full"],
      [413, "too_large", "too_large"],
      [402, "unpaid", "unpaid"],
      [400, "invalid", "invalid"],
    ] as const) {
      status = s;
      answer = { error };
      const e = await c.driveRename("fil_1", "x").catch((x: unknown) => x);
      expect((e as ClientError).code).toBe(code);
    }
  });
});

describe("uploadFile", () => {
  it("sends every part, three at a time, then finishes, reporting progress", async () => {
    const c = fakeClient("solo");
    const sent: number[] = [];
    const item = await uploadFile(c, blob(20 * MiB, "video.mp4"), { folder: null }, { onProgress: (n) => sent.push(n), sleep: noWait });
    expect(item.name).toBe("video.mp4");
    expect(item.sizeBytes).toBe(20 * MiB);
    expect(sent.at(-1)).toBe(20 * MiB);
    expect((await c.drive()).items.map((d) => d.id)).toContain(item.id);
  });

  it("retries a part when the network blinks, and gives up on a refusal", async () => {
    const c = fakeClient("solo");
    let blinks = 2;
    const flaky = { ...c, driveSendPart: (h: string, n: number, b: Blob) => (blinks-- > 0 ? Promise.reject(new ClientError("offline")) : c.driveSendPart(h, n, b)) };
    expect((await uploadFile(flaky, blob(10), { folder: null }, { sleep: noWait })).sizeBytes).toBe(10);
    const refused = { ...c, driveSendPart: () => Promise.reject(new ClientError("full")) };
    await expect(uploadFile(refused, blob(10), { folder: null }, { sleep: noWait })).rejects.toMatchObject({ code: "full" });
  });

  it("resumes from its handle, sending only the parts Drive does not hold", async () => {
    const c = fakeClient("solo");
    const file = blob(17 * MiB);
    let handle = "";
    let fail = true;
    const once = { ...c, driveSendPart: (h: string, n: number, b: Blob) => (n === 3 && fail ? Promise.reject(new ClientError("full")) : c.driveSendPart(h, n, b)) };
    await expect(uploadFile(once, file, { folder: null }, { onHandle: (h) => (handle = h), sleep: noWait })).rejects.toBeInstanceOf(ClientError);
    expect((await c.driveUploadStatus(handle)).received).toEqual([1, 2]);
    fail = false;
    const parts: number[] = [];
    const watch = { ...c, driveSendPart: (h: string, n: number, b: Blob) => (parts.push(n), c.driveSendPart(h, n, b)) };
    let first = -1;
    const item = await uploadFile(watch, file, { folder: null }, { handle, sleep: noWait, onProgress: (n) => (first = first < 0 ? n : first) });
    expect(parts).toEqual([3]);
    expect(first).toBe(16 * MiB);
    expect(item.sizeBytes).toBe(17 * MiB);
  });

  it("stops when cancelled", async () => {
    const c = fakeClient("solo");
    const stop = new AbortController();
    stop.abort();
    await expect(uploadFile(c, blob(10), { folder: null }, { signal: stop.signal, sleep: noWait })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("a new version replaces the file's bytes and keeps the old one", async () => {
    const c = fakeClient("solo");
    await uploadFile(c, blob(99, "Q4 investor update.md"), { folder: null, replace: "fl_q4" }, { sleep: noWait });
    const f = await c.driveFile("fl_q4");
    expect(f.version).toBe(2);
    expect(f.versions.map((v) => [v.version, v.current])).toEqual([
      [2, true],
      [1, false],
    ]);
  });
});

describe("the Drive page's cache keys", () => {
  it("keeps each space's root and trash apart", () => {
    expect(driveKey({})).toBe("drive");
    expect(driveKey({ space: "private" })).toBe("drive:private");
    expect(driveKey({ trash: true })).toBe("drive:trash");
    expect(driveKey({ trash: true, space: "private" })).toBe("drive:trash:private");
    expect(driveKey({ folder: "fld_1" })).toBe("drive:fld_1");
  });
});

describe("the fake Drive", () => {
  it("makes folders, names the path above, and moves files into them", async () => {
    const c = fakeClient("solo");
    const a = await c.driveNewFolder({ name: "A", parent: null });
    const b = await c.driveNewFolder({ name: "B", parent: a.id });
    expect(await c.drive({ folder: b.id })).toMatchObject({ folder: { name: "B" }, path: [{ id: a.id, name: "A" }] });
    await c.driveMove("fl_q4", b.id);
    expect((await c.drive({ folder: b.id })).items.map((d) => d.id)).toEqual(["fl_q4"]);
    await expect(c.driveNewFolder({ name: "a/b", parent: null })).rejects.toMatchObject({ code: "invalid" });
  });

  it("trashes, restores and deletes forever only from the trash", async () => {
    const c = fakeClient("solo");
    await expect(c.drivePurge("fl_q4")).rejects.toMatchObject({ code: "conflict" });
    await c.driveTrash("fl_q4");
    expect((await c.drive()).items.map((d) => d.id)).not.toContain("fl_q4");
    expect((await c.drive({ trash: true })).items.map((d) => d.id)).toEqual(["fl_q4"]);
    expect(await c.driveSearch("investor")).toEqual([]);
    await c.driveRestore("fl_q4");
    expect((await c.driveSearch("investor")).map((d) => d.id)).toEqual(["fl_q4"]);
    await c.driveTrash("fl_q4");
    await c.drivePurge("fl_q4");
    expect((await c.drive({ trash: true })).items).toEqual([]);
  });

  it("keeps Only me apart: its folders say so, and its trash is its own", async () => {
    const c = fakeClient("org");
    const mine = await c.driveNewFolder({ name: "Mine", parent: null, space: "private" });
    expect((await c.drive({ folder: mine.id })).folder).toMatchObject({ name: "Mine", space: "private" });
    expect((await c.drive({ folder: "fld_reports" })).folder).toMatchObject({ space: "workspace" });
    await c.driveTrash(mine.id);
    expect((await c.drive({ trash: true, space: "private" })).items.map((d) => d.id)).toEqual([mine.id]);
    expect((await c.drive({ trash: true })).items.map((d) => d.id)).not.toContain(mine.id);
    await c.driveRestore(mine.id);
    expect((await c.drive({ space: "private" })).items.map((d) => d.id)).toEqual([mine.id]);
  });

  it("a trashed folder takes what is inside with it, and lists once in the trash", async () => {
    const c = fakeClient("solo");
    await c.driveTrash("fld_reports");
    expect((await c.drive({ trash: true })).items.map((d) => d.id)).toEqual(["fld_reports"]);
    expect((await c.driveSearch("close")).map((d) => d.id)).toEqual([]);
  });

  it("shares, answers a link once, revokes, and restores a version as a new one", async () => {
    const c = fakeClient("solo");
    const link = await c.driveShare("fl_leads", { kind: "link", days: 7 }, "viewer");
    expect(link.linkUrl).toMatch(/dlk_/);
    await expect(c.driveShare("fl_leads", { kind: "link", days: 7 }, "editor")).rejects.toMatchObject({ code: "invalid" });
    expect((await c.driveFile("fl_leads")).shares.map((s) => s.kind)).toEqual(["link"]);
    await c.driveUnshare(link.share.id);
    expect((await c.driveFile("fl_leads")).shares).toEqual([]);
    const h = await c.driveStartUpload({ name: "x", bytes: 3, folder: null, replace: "fl_leads" });
    await c.driveSendPart(h.handle, 1, new Blob(["abc"]));
    await c.driveFinishUpload(h.handle);
    const before = await c.driveFile("fl_leads");
    await c.driveRestoreVersion("fl_leads", before.versions.find((v) => v.version === 1)!.id);
    const after = await c.driveFile("fl_leads");
    expect(after.version).toBe(3);
    expect(after.item.sizeBytes).toBe(241_900);
  });
});
