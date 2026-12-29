// Drive through the client port: the http adapter's requests, the upload orchestrator (parts, retries,
// resuming, cancelling) and the fake's in-memory Drive the previews and screen tests run on.
import { describe, expect, it } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError } from "../src/client/port";
import { uploadFile, uploadToRequest } from "../src/lib/upload";
import { activityLine, activityParts, driveKey, finishEdit, freshFolderName, matchPeople, mayAllowEditLinks, moveFrom, recentFirst, shareLabel, spaceFrom, spaceOptions, validName, withRecent } from "../src/pages/drive";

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
    await c.drive({ space: "team:tem_0123456789abcdefghijklmnop" });
    expect(seen.slice(1).map((s) => s.url)).toEqual(["/api/drive?folder=fld_1", "/api/drive?space=private", "/api/drive?trash=1", "/api/drive?space=team%3Atem_0123456789abcdefghijklmnop"]);
    answer = { shares: [{ id: "shr_1", kind: "person", ref: "usr_2", name: null, role: "editor", expiresAt: null }] };
    expect(await c.driveFolderShares("fld_1")).toEqual([{ id: "shr_1", kind: "person", ref: "usr_2", name: null, role: "editor", expiresAt: null }]);
    expect(seen.at(-1)!.url).toBe("/api/drive/folders/fld_1");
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

  it("a finish that landed but whose answer was lost finishes again on retry, sends nothing, and makes one file", async () => {
    const c = fakeClient("solo");
    const before = (await c.drive()).items.length;
    let handle = "";
    // Drive finishes the upload every time; the answer never makes it back.
    const lost = { ...c, driveFinishUpload: (h: string) => c.driveFinishUpload(h).then(() => Promise.reject(new ClientError("offline"))) };
    await expect(uploadFile(lost, blob(10 * MiB, "deck.pdf"), { folder: null }, { onHandle: (h) => (handle = h), sleep: noWait })).rejects.toMatchObject({ code: "offline" });
    let parts = 0;
    const counting = { ...c, driveSendPart: (h: string, n: number, b: Blob) => (parts++, c.driveSendPart(h, n, b)) };
    const sent: number[] = [];
    const item = await uploadFile(counting, blob(10 * MiB, "deck.pdf"), { folder: null }, { handle, onProgress: (n) => sent.push(n), sleep: noWait });
    expect(parts).toBe(0);
    expect(sent.at(-1)).toBe(10 * MiB);
    expect(item.name).toBe("deck.pdf");
    expect(await c.driveUploadStatus(handle)).toMatchObject({ state: "completed", versionId: expect.stringMatching(/^ver_/) });
    expect((await c.drive()).items.length).toBe(before + 1);
  });

  it("gives up an upload cancelled before Drive answered its start, so its space is not held", async () => {
    const c = fakeClient("solo");
    let begin!: () => void;
    const started = new Promise<void>((r) => (begin = r));
    const aborted: string[] = [];
    let handle = "";
    const slow = {
      ...c,
      driveStartUpload: (input: Parameters<typeof c.driveStartUpload>[0]) => started.then(() => c.driveStartUpload(input)).then((t) => ((handle = t.handle), t)),
      driveAbortUpload: (h: string) => (aborted.push(h), c.driveAbortUpload(h)),
      driveSendPart: () => Promise.reject(new Error("no part may be sent")),
    };
    const stop = new AbortController();
    const seen: string[] = [];
    const run = uploadFile(slow, blob(10, "late.txt"), { folder: null }, { signal: stop.signal, onHandle: (h) => seen.push(h), sleep: noWait });
    stop.abort();
    begin();
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect(handle).not.toBe("");
    expect(aborted).toEqual([handle]);
    expect(seen).toEqual([]);
    await expect(c.driveUploadStatus(handle)).rejects.toMatchObject({ code: "not_found" });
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

describe("the Drive page's activity lines", () => {
  const row = (action: string, by: { kind: "user" | "agent" | "app" | "link" | "system"; name: string | null }, targetName: string | null = "Reports") => ({ id: "aud_1", at: "2026-12-14T00:00:00Z", action, by, target: "fld_aaaaaaaaaaaaaaaa", targetName });
  it("says each act in words, never an internal name, an id, or the system as a someone", () => {
    expect(activityLine(row("folder.remembered", { kind: "user", name: "Bob" }), true)).toBe("Bob let agents use Reports");
    expect(activityLine(row("folder.forgotten", { kind: "user", name: "Bob" }), false)).toBe("Bob stopped agents using this folder");
    expect(activityLine(row("folder.deleted", { kind: "system", name: null }), true)).toBe("Deleted Reports forever");
    expect(activityLine(row("file.trashed", { kind: "agent", name: null }, null), true)).toBe("An agent moved it to the trash");
    expect(activityLine(row("file.deduplicated", { kind: "system", name: null }), true)).toBeNull();
    expect(activityLine(row("member.departed", { kind: "system", name: null }), true)).toBeNull();
    for (const a of ["file.created", "file.copied", "folder.remembered", "edit_links.set"]) expect(activityLine(row(a, { kind: "user", name: "Ada" }), true)).not.toMatch(/Stored|memory|remember|Admetos|fld_|\./);
  });
  it("keeps the item's name apart from the verb, so only the name is ever cut", () => {
    expect(activityParts(row("folder.remembered", { kind: "user", name: "Bob" }), true)).toEqual({ who: "Bob", before: "let agents use ", name: "Reports", after: "" });
    expect(activityParts(row("file.copied", { kind: "user", name: "Bob" }), true)).toEqual({ who: "Bob", before: "made ", name: "Reports", after: " as a copy" });
    expect(activityParts(row("file.trashed", { kind: "agent", name: null }), false)).toEqual({ who: "An agent", before: "moved it to the trash", name: "", after: "" });
  });
});

describe("finishing an edit in place", () => {
  it("leaves a newer edit open when an older save lands: a rename blurred by New folder keeps the draft", async () => {
    const session = { current: 0 };
    const closed: number[] = [];
    const focused: string[] = [];
    let land!: (id: string) => void;
    // The rename is open (session 1) and blurs: its save goes out.
    session.current++;
    const renaming = finishEdit(session, () => new Promise<string>((r) => (land = r)), { close: () => closed.push(1), focus: (id) => focused.push(id) });
    // New folder opens its draft (session 2) before the rename lands.
    session.current++;
    land("fl_report");
    expect(await renaming).toBe(true);
    expect(closed).toEqual([]);
    expect(focused).toEqual([]);
    // The draft's own save then closes it and focuses the folder it made.
    expect(await finishEdit(session, async () => "fd_board", { close: () => closed.push(2), focus: (id) => focused.push(id) })).toBe(true);
    expect(closed).toEqual([2]);
    expect(focused).toEqual(["fd_board"]);
  });

  it("keeps a refused edit open", async () => {
    const closed: number[] = [];
    expect(await finishEdit({ current: 1 }, async () => false, { close: () => closed.push(1), focus: () => {} })).toBe(false);
    expect(closed).toEqual([]);
  });
});

describe("names on the Drive page", () => {
  const share = (kind: "person" | "agent" | "workspace" | "link", ref: string | null, name: string | null) => ({ id: "shr_1", kind, ref, name, role: "viewer" as const, expiresAt: null });
  it("names who a share is with from the members and agents lists, and never shows an id", () => {
    const names = new Map([["usr_ben", "Ben Ito"], ["agt_scout", "Scout"]]);
    expect(shareLabel(share("person", "usr_ben", null), names)).toBe("Ben Ito");
    expect(shareLabel(share("agent", "agt_scout", null), names)).toBe("Scout");
    expect(shareLabel(share("person", "usr_ben", "Former member"), names)).toBe("Former member");
    expect(shareLabel(share("person", "usr_dev", null), names)).toBe("Someone");
    expect(shareLabel(share("agent", "agt_gone", null))).toBe("An agent");
    expect(shareLabel(share("link", null, null))).toBe("Anyone with the link");
    for (const s of [share("person", "usr_dev", null), share("agent", "agt_gone", null), share("workspace", "org_other", null)]) expect(shareLabel(s)).not.toMatch(/_|urn/);
  });
  it("gives a new folder a name nothing beside it has, and takes only names Drive takes", () => {
    expect(freshFolderName([])).toBe("Untitled folder");
    expect(freshFolderName([{ name: "untitled folder" }, { name: "Untitled folder 2" }])).toBe("Untitled folder 3");
    expect(validName("Board pack")).toBe(true);
    expect(validName("   ")).toBe(false);
    expect(validName("a/b")).toBe(false);
    expect(validName("a\\b")).toBe(false);
    expect(validName("x".repeat(256))).toBe(false);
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

  it("lists folder grants and lets visitors view but never replace folder contents", async () => {
    const c = fakeClient("org");
    const view = await c.driveShare("fld_reports", { kind: "link", days: 7 }, "viewer");
    const token = view.linkUrl!.split("/").at(-1)!;
    expect((await c.folderLink(token)).path[0]?.id).toBe("fld_reports");
    await c.driveUnshare(view.share.id);
    await expect(c.folderLink(token)).rejects.toMatchObject({ code: "not_found" });
    await expect(c.driveShare("fld_reports", { kind: "link", days: 7 }, "editor")).rejects.toMatchObject({ code: "invalid" });
    const r = await c.driveShare("fld_reports", { kind: "person", id: "usr_eli" }, "editor");
    expect((await c.driveFolderShares("fld_reports")).map((s) => s.id)).toContain(r.share.id);
    await c.driveUnshare(r.share.id);
    expect((await c.driveFolderShares("fld_reports")).map((s) => s.id)).not.toContain(r.share.id);
    await expect(c.driveFolderShares("fl_q4")).rejects.toMatchObject({ code: "not_found" });
  });

  it("a search from Workspace finds an Only me file, and Move opens on Only me's folders", async () => {
    const c = fakeClient("org");
    const mine = await c.driveNewFolder({ name: "Mine", parent: null, space: "private" });
    const own = await uploadFile(c, blob(10, "secret plan.md"), { folder: null, space: "private" }, { sleep: noWait });
    const [hit] = await c.driveSearch("secret plan");
    expect(hit).toMatchObject({ id: own.id, space: "private", folder: null });
    const at = moveFrom(hit!, { space: "workspace", folder: "fld_reports" });
    expect(at).toEqual({ space: "private", start: null });
    expect((await c.drive({ space: at.space })).items.map((d) => d.id)).toContain(mine.id);
    expect((await c.drive({})).items.map((d) => d.id)).not.toContain(mine.id);
    // A row in a folder opens the picker in that folder.
    expect(moveFrom({ ...hit!, space: "workspace", folder: "fld_reports" }, { space: "private", folder: null })).toEqual({ space: "workspace", start: "fld_reports" });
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
    // An edit link waits for the workspace to allow them, and lasts a week at most (ADR 0053 decision 24).
    await expect(c.driveShare("fl_leads", { kind: "link", days: 7 }, "editor")).rejects.toMatchObject({ code: "forbidden" });
    await c.driveSetEditLinks(true);
    expect((await c.driveUsage()).editLinks).toBe(true);
    await expect(c.driveShare("fl_leads", { kind: "link", days: 30 }, "editor")).rejects.toMatchObject({ code: "invalid" });
    const edit = await c.driveShare("fl_leads", { kind: "link", days: 7 }, "editor");
    expect(edit.linkUrl).toMatch(/\/r\/dle_/);
    expect((await c.driveUsage()).editLinkCount).toBe(1);
    // Turning them off ends the edit links, as Drive does; the count is what the confirm says it ends.
    await c.driveSetEditLinks(false);
    expect((await c.driveUsage()).editLinkCount).toBe(0);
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

describe("file requests through the port", () => {
  it("makes one on a folder, sends a file in through its link, and the file lands attributed to the link", async () => {
    const c = fakeClient("org");
    const made = await c.driveRequestFiles("fld_reports", { days: 7, note: "Receipts", maxFiles: 1, maxBytes: 12 * MiB });
    expect(made.share).toMatchObject({ kind: "link", role: "upload" });
    const token = made.linkUrl.split("/r/")[1]!;
    expect(await c.fileRequest(token)).toMatchObject({ folder: "Reports", note: "Receipts" });
    const sent: number[] = [];
    expect(await uploadToRequest(c, token, blob(10 * MiB, "scan.pdf"), { onProgress: (n) => sent.push(n), sleep: noWait })).toEqual({ name: "scan.pdf", bytes: 10 * MiB, blocked: false });
    expect(sent.at(-1)).toBe(10 * MiB);
    expect((await c.drive({ folder: "fld_reports" })).items.find((d) => d.name === "scan.pdf")?.by).toEqual({ kind: "link", name: null });
    await expect(c.driveRequestFiles("fld_reports", { days: 90 })).rejects.toMatchObject({ code: "invalid" });
    const receipts = () => c.files({ op: "uploadReceipts", folder: "fld_reports", request: made.share.id });
    expect((await c.files({ op: "uploadLinks", folder: "fld_reports" })).items.find(r => r.id === made.share.id)).toMatchObject({
      state: "full", remainingFiles: 0, remainingBytes: 2 * MiB, received: 1, reservedFiles: 0, note: "Receipts",
    });
    await expect(c.requestStartUpload(token, { name: "more", bytes: 100 })).rejects.toMatchObject({ code: "full" });
    await expect(c.driveRequestFiles("fld_reports", { days: 7, maxFiles: 1001 })).rejects.toMatchObject({ code: "invalid" });
    await c.driveUnshare(made.share.id);
    expect(await receipts()).toMatchObject({
      request: { id: made.share.id, state: "closed", receivedBytes: 10 * MiB },
      items: [{ bytes: 10 * MiB, result: "delivered", file: { name: "scan.pdf" } }],
    });
    expect((await receipts()).request.note).toBeUndefined();
    await expect(c.fileRequest(token)).rejects.toMatchObject({ code: "not_found" });
  });

  it("the http adapter sends a request's calls to its own routes", async () => {
    const seen: string[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      seen.push(`${init.method ?? "GET"} ${url}`);
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;
    const c = httpClient(fetcher);
    await c.fileRequest("dfr_t");
    await c.requestStartUpload("dfr_t", { name: "a", bytes: 1 });
    await c.requestSendPart("dfr_t", "h.x", 1, new Blob(["a"]));
    await c.requestUploadStatus("dfr_t", "h.x");
    await c.requestFinishUpload("dfr_t", "h.x");
    await c.requestAbortUpload("dfr_t", "h.x");
    await c.driveRequestFiles("fld_1", { days: 7 });
    expect(seen).toEqual([
      "GET /api/requests/dfr_t",
      "POST /api/requests/dfr_t/uploads",
      "POST /api/requests/dfr_t/uploads/h.x/parts/1",
      "GET /api/requests/dfr_t/uploads/h.x",
      "POST /api/requests/dfr_t/uploads/h.x/complete",
      "POST /api/requests/dfr_t/uploads/h.x/abort",
      "POST /api/drive/folders/fld_1/requests",
    ]);
  });
});

describe("the space switcher", () => {
  const member = (id: string, teams: string[]) => ({ id, name: id, email: `${id}@example.com`, role: "member" as const, teams, online: false });
  const people = { members: [member("usr_me", ["tm_b", "tm_a"]), member("usr_other", ["tm_c"])], teams: [{ id: "tm_a", name: "Ops", members: 2 }, { id: "tm_b", name: "Design", members: 1 }, { id: "tm_c", name: "Growth", members: 1 }] };

  it("offers the workspace's space, the viewer's own, and each team they are in, by name", () => {
    expect(spaceOptions(people, "usr_me")).toEqual([
      { value: "workspace", label: "Workspace" },
      { value: "private", label: "Only me" },
      { value: "team:tm_b", label: "Design" },
      { value: "team:tm_a", label: "Ops" },
    ]);
    expect(spaceOptions(null, "usr_me").map((o) => o.value)).toEqual(["workspace", "private"]);
  });

  it("reads the space from the address, and keeps a team's listing apart in the cache", () => {
    expect(spaceFrom("team:tm_a", false)).toBe("team:tm_a");
    expect(spaceFrom("team:tm_a", true)).toBe("workspace");
    expect(spaceFrom("team:../x", false)).toBe("workspace");
    expect(spaceFrom("private", false)).toBe("private");
    expect(driveKey({ space: "team:tm_a" })).toBe("drive:team:tm_a");
    expect(driveKey({ space: "team:tm_a", trash: true })).toBe("drive:trash:team:tm_a");
    expect(driveKey({ space: "private" })).toBe("drive:private");
    expect(driveKey({})).toBe("drive");
  });
});

describe("who answers for edit links", () => {
  it("is an owner or admin, in a personal workspace as in a team's, as Drive's own check asks", async () => {
    expect(mayAllowEditLinks("owner")).toBe(true);
    expect(mayAllowEditLinks("admin")).toBe(true);
    expect(mayAllowEditLinks("member")).toBe(false);
    expect(mayAllowEditLinks(undefined)).toBe(false);
    // The solo fixture is a personal workspace whose viewer owns it: they are asked, never told to ask an owner.
    const me = await fakeClient("solo").viewer();
    expect(me.workspace.personal).toBe(true);
    expect(mayAllowEditLinks(me.workspace.role)).toBe(true);
  });
});

describe("Drive's shorter paths", () => {
  it("offers the folders moved into most recently first, the rest as listed", () => {
    const folders = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(recentFirst(folders, ["c", "x", "a"]).map((f) => f.id)).toEqual(["c", "a", "b", "d"]);
    expect(recentFirst(folders, []).map((f) => f.id)).toEqual(["a", "b", "c", "d"]);
    expect(withRecent(["a", "b"], "b")).toEqual(["b", "a"]);
    expect(withRecent(Array.from({ length: 8 }, (_, i) => `f${i}`), "new")).toHaveLength(8);
  });
  it("finds people by what was typed, names that start with it first", () => {
    const people = [{ value: "1", label: "Nia Brooks" }, { value: "2", label: "Ben Ito" }, { value: "3", label: "Bea Brooks" }, { value: "4", label: "Cleo Park" }];
    expect(matchPeople(people, "b").map((p) => p.label)).toEqual(["Ben Ito", "Bea Brooks", "Nia Brooks"]);
    expect(matchPeople(people, " ben ito ").map((p) => p.label)).toEqual(["Ben Ito"]);
    expect(matchPeople(people, "ark").map((p) => p.label)).toEqual(["Cleo Park"]);
    expect(matchPeople(people, "")).toEqual([]);
  });
});
