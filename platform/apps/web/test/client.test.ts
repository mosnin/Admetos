import { describe, expect, it, vi } from "vitest";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError, composeClient, SURFACES, type Surface } from "../src/client/port";
import { memoryFeed, NUDGE_DEBOUNCE_MS, POLL_MS, streamFeed, type FeedTimers } from "../src/client/realtime";

describe("client port", () => {
  it("never serves fixtures in production: a pending surface refuses with what it waits on", async () => {
    const live = fakeClient("org");
    const client = composeClient(live, null);
    const pending = (Object.keys(SURFACES) as Surface[]).filter((s) => SURFACES[s].status === "pending");
    expect(pending.length).toBeGreaterThan(0);
    const err = await client.agents().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClientError);
    expect((err as ClientError).code).toBe("pending");
    expect((err as ClientError).waitingOn).toBe(SURFACES.agents.source);
    expect((await client.viewer()).workspace.slug).toBe("northwind");
  });

  it("lists exactly the surfaces the http adapter calls as live", () => {
    expect((Object.keys(SURFACES) as Surface[]).filter((s) => SURFACES[s].status === "live").sort()).toEqual([
      "audit",
      "chooseSlackChannels",
      "connections",
      "drive",
      "driveAbortUpload",
      "driveActivity",
      "driveApplyPlan",
      "driveArchive",
      "driveContentUrl",
      "driveCopy",
      "driveDeleteTrash",
      "driveDiscardTransfer",
      "driveDisplay",
      "driveFile",
      "driveFinishUpload",
      "driveFolderShares",
      "driveMove",
      "driveNewFolder",
      "driveOpenWith",
      "drivePendingTransfers",
      "drivePicker",
      "drivePlanBulk",
      "drivePlanCopy",
      "drivePreference",
      "drivePurge",
      "drivePurgeCheck",
      "driveRead",
      "driveRename",
      "driveRequestFiles",
      "driveRestore",
      "driveRestoreVersion",
      "driveResumeTransfer",
      "driveScan",
      "driveSearch",
      "driveSendPart",
      "driveSetEditLinks",
      "driveSetQuota",
      "driveShare",
      "driveStartUpload",
      "driveStorage",
      "driveStream",
      "driveTrash",
      "driveUnshare",
      "driveUploadStatus",
      "driveUsage",
      "driveVersionAction",
      "fileDesktop",
      "fileMeetings",
      "filePush",
      "fileRequest",
      "fileWorkspaces",
      "files",
      "folderLink",
      "members",
      "requestAbortUpload",
      "requestFinishUpload",
      "requestSendPart",
      "requestStartUpload",
      "requestUploadStatus",
      "saveSetup",
      "setAgentColor",
      "setup",
      "slackChannels",
      "viewer",
      "wallet",
      "work",
    ]);
  });

  it("votes are idempotent and multi-person approvals count down", async () => {
    const c = fakeClient("org");
    const waiting = await c.approvals("waiting");
    const multi = waiting.find((a) => a.votesNeeded > 1);
    const single = waiting.find((a) => a.votesNeeded === 1 && a.mayVote)!;
    const first = await c.decide(single.handle, "approve", "k1");
    const again = await c.decide(single.handle, "approve", "k1");
    expect(first.status).toBe("approved");
    expect(again).toEqual(first);
    if (multi) expect((await c.decide(multi.handle, "approve", "k2")).votesNeeded).toBe(multi.votesNeeded - 1);
  });

  it("a brand-new account has nothing but setup", async () => {
    const home = await fakeClient("new").home();
    expect(home).toMatchObject({ waiting: [], work: [], agents: [], setup: { agents: false, connections: false, budget: false } });
  });

  it("maps status codes to the closed error set and 501 to pending", async () => {
    const answer = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const code = (f: typeof fetch) => httpClient(f).viewer().catch((e: ClientError) => [e.code, e.waitingOn]);
    expect(await code(answer(401))).toEqual(["unauthenticated", undefined]);
    expect(await code(answer(501, { waitingOn: "ADR 0051" }))).toEqual(["pending", "ADR 0051"]);
    expect(await code(answer(502))).toEqual(["unavailable", undefined]);
    expect(await code((async () => { throw new TypeError("network"); }) as unknown as typeof fetch)).toEqual(["offline", undefined]);
  });
});

function fakeTimers() {
  let t = 0;
  const due = new Map<number, { at: number; fn: () => void; every?: number }>();
  let id = 0;
  const timers: FeedTimers = {
    setTimeout: (fn, ms) => (due.set(++id, { at: t + ms, fn }), id),
    clearTimeout: (i) => void due.delete(i as number),
    setInterval: (fn, ms) => (due.set(++id, { at: t + ms, fn, every: ms }), id),
    clearInterval: (i) => void due.delete(i as number),
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      t = next[1].at;
      if (next[1].every) next[1].at += next[1].every;
      else due.delete(next[0]);
      next[1].fn();
    }
    t = end;
  };
  return { timers, advance };
}

describe("realtime feed", () => {
  it("debounces a burst of messages into one refetch", async () => {
    const { timers, advance } = fakeTimers();
    let source!: { onmessage: (() => void) | null; onopen: (() => void) | null; onerror: (() => void) | null; close: () => void };
    const feed = streamFeed({ streamUrl: async () => "https://stream.example/sse", open: () => (source = { onmessage: null, onopen: null, onerror: null, close: () => {} }), timers });
    const nudge = vi.fn();
    feed.subscribe(nudge);
    await Promise.resolve();
    await Promise.resolve();
    for (let i = 0; i < 5; i++) source.onmessage?.();
    advance(NUDGE_DEBOUNCE_MS - 1);
    expect(nudge).not.toHaveBeenCalled();
    advance(1);
    expect(nudge).toHaveBeenCalledTimes(1);
  });

  it("polls when there is no stream, and stops when unsubscribed", async () => {
    const { timers, advance } = fakeTimers();
    const nudge = vi.fn();
    const stop = streamFeed({ streamUrl: async () => null, timers }).subscribe(nudge);
    await Promise.resolve();
    await Promise.resolve();
    advance(POLL_MS + NUDGE_DEBOUNCE_MS);
    expect(nudge).toHaveBeenCalledTimes(1);
    stop();
    advance(POLL_MS * 3);
    expect(nudge).toHaveBeenCalledTimes(1);
  });

  it("memory feed reaches every subscriber", () => {
    const f = memoryFeed();
    const a = vi.fn();
    const off = f.subscribe(a);
    f.emit();
    off();
    f.emit();
    expect(a).toHaveBeenCalledTimes(1);
    expect(f.subscribers()).toBe(0);
  });
});
