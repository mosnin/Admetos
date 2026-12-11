// The live collab feed: reconnect with backoff, a full resync on every (re)open, polling when the feed is not
// available, and the port over the real collab service in memory hearing comments, reactions, resolves,
// presence and inbox changes without a reload. Offline and deterministic: fake timers, the memory transport.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collabClient, INBOX_POLL_MS, roomIdFor, PRESENCE_EVERY_MS, THREADS_POLL_MS, type Subject, type Who } from "../src/client/collab";
import { BACKOFF_MS, liveFeed, type LiveConnector, readLiveMessage, sseConnector } from "../src/client/collab-live";
import { memoryCollab } from "../src/client/collab-memory";
import { FAKE_NOW } from "../src/client/fake";

const ME = { id: "usr_ada", name: "Ada Okafor" };
const clock = () => FAKE_NOW;
const deploy: Subject = { kind: "approval", id: "apr_01jq8x2m4n6p8r0t2v4x6z8b0f", title: "Deploy northwind/web" };

/** Lets every pending promise and microtask run, without moving the clock. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the reconnecting feed", () => {
  /** A connector whose streams the test opens, fails and refuses by hand. */
  function scripted() {
    const attempts: { open(): void; error(): void; message(m: unknown): void; refuse?: boolean }[] = [];
    let mode: "ok" | "fail" | "off" = "ok";
    const connector: LiveConnector = {
      async connect(_target, on) {
        attempts.push(on);
        if (mode === "fail") throw new Error("down");
        if (mode === "off") return null;
        return { close: () => undefined };
      },
    };
    return { connector, attempts, set: (m: typeof mode) => void (mode = m) };
  }

  it("resyncs on every open, backs off 1, 2, 4 s while down, and starts over after it opened", async () => {
    const s = scripted();
    const states: boolean[] = [];
    liveFeed(s.connector).open({ room: "r" }, { message: () => undefined, live: (up) => states.push(up) });
    await settle();
    s.attempts[0]!.open();
    expect(states).toEqual([true]);

    s.set("fail");
    s.attempts[0]!.error();
    expect(states).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0] - 1);
    expect(s.attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.attempts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[1]);
    expect(s.attempts).toHaveLength(3);
    s.set("ok");
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[2]);
    expect(s.attempts).toHaveLength(4);
    s.attempts[3]!.open();
    // Up again: the caller resyncs from the store rather than trusting what it heard before the drop.
    expect(states).toEqual([true, false, true]);

    s.attempts[3]!.error();
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]);
    expect(s.attempts).toHaveLength(5);
  });

  it("says once that live updates are unavailable and never retries", async () => {
    const s = scripted();
    s.set("off");
    const states: boolean[] = [];
    liveFeed(s.connector).open({ inbox: true }, { message: () => undefined, live: (up) => states.push(up) });
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(states).toEqual([false]);
    expect(s.attempts).toHaveLength(1);
  });

  it("ignores anything a closed or abandoned stream says", async () => {
    const s = scripted();
    const heard: unknown[] = [];
    const close = liveFeed(s.connector).open({ room: "r" }, { message: (m) => heard.push(m), live: (up) => heard.push(up) });
    await settle();
    close();
    s.attempts[0]!.open();
    s.attempts[0]!.message({ t: "inbox" });
    s.attempts[0]!.error();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heard).toEqual([]);
    expect(s.attempts).toHaveLength(1);
  });

  it("reads Ably's SSE frames and plain messages, and drops what it does not know", () => {
    const frame = JSON.stringify({ id: "x", name: "collab", encoding: "json", data: JSON.stringify({ t: "threads", threadId: "th_1" }) });
    expect(readLiveMessage(frame)).toEqual({ t: "threads", threadId: "th_1" });
    expect(readLiveMessage({ t: "presence", connectionId: "c1", principalId: "usr_ben", kind: "person", name: "Ben", presence: {} })).toEqual({ t: "presence", connectionId: "c1", principalId: "usr_ben", kind: "person", name: "Ben" });
    expect(readLiveMessage({ t: "update", seq: 3 })).toBeNull();
    expect(readLiveMessage("not json")).toBeNull();
    expect(readLiveMessage({ t: "presence", connectionId: "c1" })).toBeNull();
  });

  it("opens the Worker's SSE URL, and reports unavailable when the Worker has none", async () => {
    const opened: string[] = [];
    const source = { onopen: null, onmessage: null, onerror: null, close: () => undefined } as { onopen: null | (() => void); onmessage: null | ((e: { data: unknown }) => void); onerror: null | (() => void); close(): void };
    const sse = sseConnector({ streamUrl: async (t) => ("room" in t ? `https://rt.example/sse?c=${t.room}` : null), open: (url) => (opened.push(url), source) });
    const heard: unknown[] = [];
    expect(await sse.connect({ inbox: true }, { open: () => undefined, message: () => undefined, error: () => undefined })).toBeNull();
    await sse.connect({ room: "doc" }, { open: () => heard.push("open"), message: (m) => heard.push(m), error: () => heard.push("error") });
    source.onopen!();
    source.onmessage!({ data: '{"t":"inbox"}' });
    source.onerror!();
    expect(opened).toEqual(["https://rt.example/sse?c=doc"]);
    expect(heard).toEqual(["open", '{"t":"inbox"}', "error"]);
  });
});

describe("the port, live over the memory service", () => {
  function setup(scenario?: "org") {
    const m = memoryCollab({ me: ME, clock, ...(scenario ? { scenario } : {}) });
    const connector = m.live(m.transport);
    const port = collabClient(m.transport, ME.id, { live: liveFeed(connector) });
    const ben = collabClient(m.as(m.principal("usr_ben", "person", "Ben Ito")), "usr_ben");
    return { m, connector, port, ben };
  }

  it("a comment, a reaction and a resolve by someone else reach an open discussion without a reload", async () => {
    const { port, ben } = setup();
    let changes = 0;
    const stop = port.follow(deploy, () => changes++);
    await settle();
    const opened = changes; // the resync on open
    expect(opened).toBe(1);

    await ben.start(deploy, "Canary looks fine.");
    await settle();
    expect(changes).toBe(opened + 1);
    const [t] = await port.threads(deploy);
    expect(t!.comments[0]!.body).toBe("Canary looks fine.");

    await ben.react(t!.comments[0]!.id, "👍", true);
    await ben.resolve(t!.id, true);
    await settle();
    expect(changes).toBe(opened + 3);

    // Live, nothing polls.
    await vi.advanceTimersByTimeAsync(THREADS_POLL_MS * 3);
    expect(changes).toBe(opened + 3);
    stop();
    await ben.reply(t!.id, "after");
    await settle();
    expect(changes).toBe(opened + 3);
  });

  it("presence arrives and leaves live, between beats", async () => {
    const { port, m } = setup();
    const seen: Who[][] = [];
    const leave = port.watch(deploy, (p) => seen.push(p));
    await settle();
    expect(seen.at(-1)).toEqual([]);

    const cleo = m.as(m.principal("usr_cleo", "person", "Cleo Park"));
    const room = roomIdFor(deploy);
    await cleo.request("POST", `/v1/rooms/${room}/messages`, { t: "join", connectionId: "conn_cleo", presence: {} });
    await settle();
    expect(seen.at(-1)).toEqual([{ id: "usr_cleo", kind: "person", name: "Cleo Park" }]);

    await cleo.request("POST", `/v1/rooms/${room}/messages`, { t: "leave", connectionId: "conn_cleo" });
    await settle();
    expect(seen.at(-1)).toEqual([]);
    leave();
  });

  it("the inbox count moves the moment someone mentions this person, and when another tab reads it", async () => {
    const { port, ben } = setup();
    let nudges = 0;
    port.followInbox(() => nudges++);
    await settle();
    const base = nudges;
    await ben.start(deploy, "@[Ada Okafor](usr_ada) can you look?");
    await settle();
    expect(nudges).toBe(base + 1);
    expect((await port.inbox()).unread).toBe(1);
    await port.markRead("all");
    await settle();
    expect(nudges).toBe(base + 2);
  });

  it("after a drop it backs off, polls meanwhile, and resyncs in full on reconnect", async () => {
    const { port, ben, connector } = setup();
    let changes = 0;
    port.follow(deploy, () => changes++);
    await settle();
    expect(connector.opened()).toBe(1);

    connector.reachable = false;
    connector.drop();
    await ben.start(deploy, "Said while you were away.");
    await settle();
    const before = changes;
    // Down: polling takes over until the feed is back.
    await vi.advanceTimersByTimeAsync(THREADS_POLL_MS);
    expect(changes).toBe(before + 1);

    connector.reachable = true;
    await vi.advanceTimersByTimeAsync(BACKOFF_MS.slice(0, 5).reduce((a, b) => a + b, 0));
    await settle();
    expect(connector.opened()).toBe(2);
    // The reconnect itself resyncs, so what was said during the gap is fetched whatever the stream carried.
    expect(changes).toBeGreaterThanOrEqual(before + 2);
    expect((await port.threads(deploy))[0]!.comments[0]!.body).toBe("Said while you were away.");
  });

  it("without a live feed it polls, as before", async () => {
    const m = memoryCollab({ me: ME, clock });
    const port = collabClient(m.transport, ME.id);
    let changes = 0;
    let inbox = 0;
    let beats = 0;
    port.follow(deploy, () => changes++);
    port.followInbox(() => inbox++);
    port.watch(deploy, () => beats++);
    await settle();
    await vi.advanceTimersByTimeAsync(Math.max(THREADS_POLL_MS, INBOX_POLL_MS, PRESENCE_EVERY_MS));
    await settle();
    expect(changes).toBe(2);
    expect(inbox).toBe(1);
    expect(beats).toBeGreaterThanOrEqual(3);
  });

  it("shares one stream per room between presence and the discussion", async () => {
    const { port, connector } = setup();
    const a = port.watch(deploy, () => undefined);
    const b = port.follow(deploy, () => undefined);
    await settle();
    expect(connector.opened()).toBe(1);
    a();
    b();
  });
});
