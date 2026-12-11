import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { RoomClient, memoryConnection } from "../src/client.js";
import { CollabError } from "../src/server.js";
import { mentionToken, toBase64 } from "../src/protocol.js";
import { inboxChannel } from "../src/rooms.js";
import { ada, bo, mallory, owner, scout, setup } from "./helpers.js";

async function roomWithTwo(permissions: unknown = {}) {
  const env = setup();
  await env.server.createRoom(ada, { id: "doc-1", permissions });
  const ca = memoryConnection(env.server, ada, env.realtime);
  const cb = memoryConnection(env.server, bo, env.realtime);
  const a = new RoomClient(ca, "doc-1", { connectionId: "conn_ada", heartbeatMs: 0, initialPresence: { cursor: 0 } });
  const b = new RoomClient(cb, "doc-1", { connectionId: "conn_bo", heartbeatMs: 0 });
  await a.connect();
  await b.connect();
  return { ...env, ca, cb, a, b };
}

describe("two clients", () => {
  it("converge after concurrent edits made while both were offline", async () => {
    const { ca, cb, a, b } = await roomWithTwo();
    a.doc.getText("body").insert(0, "hello");
    await a.flush();
    expect(b.doc.getText("body").toString()).toBe("hello");

    ca.setOnline(false);
    cb.setOnline(false);
    expect(a.status).toBe("offline");
    a.doc.getText("body").insert(0, "A: ");
    b.doc.getText("body").insert(5, " world");
    b.doc.getMap("meta").set("title", "Plan");
    expect(a.doc.getText("body").toString()).not.toBe(b.doc.getText("body").toString());

    ca.setOnline(true);
    cb.setOnline(true);
    await a.connect();
    await b.connect();
    await a.connect(); // a hears what b sent after a's own sync
    expect(a.doc.getText("body").toString()).toBe(b.doc.getText("body").toString());
    expect(a.doc.getText("body").toString()).toBe("A: hello world");
    expect(a.doc.getMap("meta").get("title")).toBe("Plan");
  });

  it("converge whatever order random concurrent edits interleave in", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const { ca, cb, a, b } = await roomWithTwo();
      let x = seed;
      const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648), x / 2147483648);
      for (let i = 0; i < 30; i++) {
        const c = rnd() < 0.5 ? a : b;
        const conn = c === a ? ca : cb;
        if (rnd() < 0.1) conn.setOnline(false);
        const t = c.doc.getText("t");
        if (rnd() < 0.7 || t.length === 0) t.insert(Math.floor(rnd() * (t.length + 1)), String.fromCharCode(97 + Math.floor(rnd() * 26)));
        else t.delete(Math.floor(rnd() * t.length), 1);
        await c.flush();
      }
      ca.setOnline(true);
      cb.setOnline(true);
      await a.connect();
      await b.connect();
      await a.connect();
      expect(a.doc.getText("t").toString()).toBe(b.doc.getText("t").toString());
    }
  });

  it("see each other's presence, broadcasts and departures", async () => {
    const { a, b } = await roomWithTwo();
    expect([...b.others.values()].map((p) => p.principalId)).toEqual(["usr_ada"]);
    expect([...a.others.values()].map((p) => p.principalId)).toEqual(["usr_bo"]);
    await a.updatePresence({ cursor: 7 });
    expect(b.others.get("conn_ada")?.presence).toEqual({ cursor: 7 });
    const heard: unknown[] = [];
    b.onEvent((e) => heard.push(e));
    await a.broadcast({ type: "ping" });
    expect(heard).toEqual([{ type: "ping" }]);
    await a.disconnect();
    expect(b.others.has("conn_ada")).toBe(false);
  });

  it("resync when a fanned-out update is missed", async () => {
    const { realtime, a, b } = await roomWithTwo();
    // Drop the next fan-out to b only.
    const publish = realtime.publish.bind(realtime);
    let dropped = false;
    realtime.publish = async (ch, name, data) => {
      if (!dropped) {
        dropped = true;
        return;
      }
      return publish(ch, name, data);
    };
    a.doc.getText("t").insert(0, "one");
    await a.flush();
    expect(b.doc.getText("t").toString()).toBe("");
    a.doc.getText("t").insert(3, " two");
    await a.flush();
    await b.flush();
    await new Promise((r) => setTimeout(r, 0));
    expect(b.doc.getText("t").toString()).toBe("one two");
  });

  it("expire presence nobody refreshes", async () => {
    const { server, clock, b } = await roomWithTwo();
    clock.advance(61_000);
    const view = await server.inspect(bo, "doc-1");
    expect(view.presence).toEqual([]);
    expect(b.status).toBe("connected");
  });
});

describe("permissions", () => {
  it("hides a room from another org and from someone with no access, and refuses writes below write", async () => {
    const env = setup();
    await env.server.createRoom(ada, { id: "secret", permissions: { defaultAccess: "read", principals: { usr_bo: "none" } } });
    await expect(env.server.getRoom(mallory, "secret")).rejects.toMatchObject({ code: "not_found" });
    await expect(env.server.getRoom(bo, "secret")).rejects.toMatchObject({ code: "not_found" });
    const cy = { ...bo, id: "usr_cy" };
    const update = toBase64(Y.encodeStateAsUpdate((() => { const d = new Y.Doc(); d.getText("t").insert(0, "x"); return d; })()));
    await expect(env.server.message(cy, "secret", { t: "update", connectionId: "conn_cy1", update })).rejects.toMatchObject({ code: "forbidden" });
    await expect(env.server.createThread(cy, "secret", { body: "hi" })).rejects.toMatchObject({ code: "forbidden" });
    expect((await env.server.listRooms(cy)).map((r) => r.id)).toEqual(["secret"]);
    expect(await env.server.listRooms(bo)).toEqual([]);
  });

  it("lets only a person create a room, and only its creator or an admin change it", async () => {
    const env = setup();
    await expect(env.server.createRoom(scout, { id: "x" })).rejects.toMatchObject({ code: "forbidden" });
    await env.server.createRoom(ada, { id: "x" });
    await expect(env.server.createRoom(ada, { id: "x" })).rejects.toMatchObject({ code: "conflict" });
    await expect(env.server.updateRoom(bo, "x", { metadata: { title: "t" } })).rejects.toMatchObject({ code: "forbidden" });
    await env.server.updateRoom(owner, "x", { metadata: { title: "t" } });
    expect((await env.server.getRoom(bo, "x")).metadata).toEqual({ title: "t" });
  });

  it("keeps agents at comment unless the room lets them write", async () => {
    const env = setup();
    await env.server.createRoom(ada, { id: "x" });
    const d = new Y.Doc();
    d.getText("t").insert(0, "agent");
    const update = toBase64(Y.encodeStateAsUpdate(d));
    await expect(env.server.message(scout, "x", { t: "update", connectionId: "conn_agt1", update })).rejects.toBeInstanceOf(CollabError);
    await env.server.createThread(scout, "x", { body: "I can comment" });
    await env.server.updateRoom(ada, "x", { permissions: { agentCeiling: "write" } });
    await env.server.message(scout, "x", { t: "update", connectionId: "conn_agt1", update });
    expect(await env.server.documentJSON(ada, "x")).toEqual({ t: "agent" });
  });

  it("refuses a connection id that belongs to someone else", async () => {
    const env = setup();
    await env.server.createRoom(ada, { id: "x" });
    await env.server.message(ada, "x", { t: "join", connectionId: "conn_same" });
    await expect(env.server.message(bo, "x", { t: "presence", connectionId: "conn_same", presence: {} })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects a malformed update without storing it", async () => {
    const env = setup();
    await env.server.createRoom(ada, { id: "x" });
    await expect(env.server.message(ada, "x", { t: "update", connectionId: "conn_ada1", update: "!!!" })).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("comments, mentions and the inbox", () => {
  it("notifies the mentioned and the subscribed, never the author, and respects unsubscribing", async () => {
    const { server } = setup();
    await server.createRoom(ada, { id: "x" });
    const t = await server.createThread(ada, "x", { body: `Look ${mentionToken("Bo", "usr_bo")}`, anchor: "block-3" });
    expect(t.comments[0]!.mentions).toEqual(["usr_bo"]);
    expect(t.subscribers.sort()).toEqual(["usr_ada", "usr_bo"]);
    expect(await server.inbox(ada)).toEqual([]);
    const [n] = await server.inbox(bo);
    expect(n).toMatchObject({ kind: "thread", threadId: t.id, roomId: "x" });
    expect(n!.activity.map((a) => a.reason)).toEqual(["mention"]);

    await server.markRead(bo, "all");
    expect(await server.unreadCount(bo)).toBe(0);
    await server.addComment(ada, t.id, "Any thoughts?");
    expect(await server.unreadCount(bo)).toBe(1);
    expect((await server.inbox(bo))[0]!.activity.map((a) => a.reason)).toEqual(["mention", "reply"]);

    await server.setSubscribed(bo, t.id, false);
    await server.markRead(bo, "all");
    await server.addComment(ada, t.id, `Again ${mentionToken("Bo", "usr_bo")}`);
    expect(await server.unreadCount(bo)).toBe(0);

    await server.addComment(bo, t.id, "Fine");
    expect(await server.unreadCount(ada)).toBe(1);
  });

  it("does not notify a mention of someone who cannot read the room, and drops inbox items when access goes", async () => {
    const { server } = setup();
    await server.createRoom(ada, { id: "x", permissions: { principals: { usr_bo: "none" } } });
    await server.createThread(ada, "x", { body: `${mentionToken("Bo", "usr_bo")} ${mentionToken("Mal", "usr_mal")}` });
    expect(await server.inbox(bo)).toEqual([]);
    await server.updateRoom(ada, "x", { permissions: {} });
    const t = await server.createThread(ada, "x", { body: mentionToken("Bo", "usr_bo") });
    expect((await server.inbox(bo)).length).toBe(1);
    await server.updateRoom(ada, "x", { permissions: { principals: { usr_bo: "none" } } });
    expect(await server.inbox(bo)).toEqual([]);
    expect(t.id).toBeTruthy();
  });

  it("edits, reacts, resolves and deletes with the right people only", async () => {
    const { server } = setup();
    await server.createRoom(ada, { id: "x" });
    const t = await server.createThread(ada, "x", { body: "first" });
    const c = t.comments[0]!;
    await expect(server.editComment(bo, c.id, "nope")).rejects.toMatchObject({ code: "forbidden" });
    expect((await server.editComment(ada, c.id, "first, edited")).editedAt).toBeDefined();
    await server.react(bo, c.id, "+1", true);
    await server.react(ada, c.id, "+1", true);
    expect((await server.react(bo, c.id, "+1", false)).reactions).toEqual([{ emoji: "+1", by: ["usr_ada"] }]);
    expect((await server.setResolved(bo, t.id, true)).resolved).toBe(true);
    expect(await server.listThreads(ada, "x", { resolved: false })).toEqual([]);
    await expect(server.deleteComment(bo, c.id)).rejects.toMatchObject({ code: "forbidden" });
    await server.deleteComment(owner, c.id);
    const after = await server.getThread(ada, t.id);
    expect(after.comments[0]).toMatchObject({ body: "", mentions: [] });
    await expect(server.deleteThread(bo, t.id)).rejects.toMatchObject({ code: "forbidden" });
    await server.deleteThread(ada, t.id);
    await expect(server.getThread(ada, t.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps product notifications in the same inbox", async () => {
    const { server } = setup();
    await expect(server.triggerNotification({ orgId: ada.orgId, recipientId: "usr_ada", kind: "thread" })).rejects.toMatchObject({ code: "invalid" });
    await server.triggerNotification({ orgId: ada.orgId, recipientId: "usr_ada", kind: "$review.requested", data: { page: "p_1" } });
    expect((await server.inbox(ada)).map((n) => n.kind)).toEqual(["$review.requested"]);
  });

  it("notifies once per id, settles once, and nudges only the recipient's inbox channel", async () => {
    const { server, realtime } = setup();
    const heard: string[] = [];
    realtime.subscribe(inboxChannel(ada.orgId, ada.id), (m) => heard.push(`ada:${(m.data as { t: string }).t}`));
    realtime.subscribe(inboxChannel(bo.orgId, bo.id), (m) => heard.push(`bo:${(m.data as { t: string }).t}`));
    const input = { orgId: ada.orgId, recipientId: ada.id, kind: "$approval.requested", id: "nt_apr_x_usr_ada", data: { kind: "approval", ref: "apr_x", title: "Ship" } };
    const first = await server.triggerNotification(input);
    await server.markRead(ada, first.id);
    const again = await server.triggerNotification(input);
    expect(again.readAt).toBeDefined();
    expect(await server.inbox(ada)).toHaveLength(1);
    await expect(server.triggerNotification({ ...input, id: "not an id" })).rejects.toMatchObject({ code: "invalid" });

    expect(await server.settleNotification({ orgId: ada.orgId, id: first.id, state: "approved" })).toBe(true);
    expect(await server.settleNotification({ orgId: ada.orgId, id: first.id, state: "denied" })).toBe(false);
    expect(await server.settleNotification({ orgId: ada.orgId, id: "nt_missing", state: "denied" })).toBe(false);
    expect((await server.inbox(ada))[0]!.data).toMatchObject({ state: "approved" });
    // Created, read, settled: three nudges, all on Ada's channel.
    expect(heard).toEqual(["ada:inbox", "ada:inbox", "ada:inbox"]);
  });

  it("nudges the inbox of everyone a comment notifies, and mints an inbox token for the caller's own channel only", async () => {
    const { server, realtime } = setup();
    await server.createRoom(ada, { id: "doc-1" });
    const heard: string[] = [];
    realtime.subscribe(inboxChannel(bo.orgId, bo.id), () => heard.push("bo"));
    realtime.subscribe(inboxChannel(ada.orgId, ada.id), () => heard.push("ada"));
    await server.createThread(ada, "doc-1", { body: `${mentionToken("Bo", bo.id)} look` });
    expect(heard).toEqual(["bo"]);
    const t = await server.issueInboxToken(bo, bo.id);
    expect(t.channel).toBe(inboxChannel(bo.orgId, bo.id));
    expect(t.channel).toMatch(/^org:org_acme:collab:inbox:[0-9a-f]+$/);
  });

  it("refreshes a client's threads when someone comments", async () => {
    const { a, b } = await roomWithTwo();
    await a.api.createThread("doc-1", { body: "hello" });
    await new Promise((r) => setTimeout(r, 0));
    expect(b.threads.map((t) => t.comments[0]!.body)).toEqual(["hello"]);
  });
});

describe("addressing an agent", () => {
  it("links mentions to the agent's URN on the comment event, only for agents that can read the room", async () => {
    const { server, events } = setup();
    await server.createRoom(ada, { id: "x", permissions: { principals: { agt_ghost: "none" } } });
    const t = await server.createThread(ada, "x", { body: `${mentionToken("Scout", "agt_scout")} ${mentionToken("Ghost", "agt_ghost")} ${mentionToken("Bo", "usr_bo")}` });
    const created = events.find((e) => e.type === "com.admetos.collab.comment.created")!;
    expect((created.data as { links: unknown[] }).links).toEqual([{ rel: "mentions", urn: "urn:admetos:govern:agent:agt_scout", is: "agent" }]);
    expect((await server.inbox(scout)).map((n) => n.threadId)).toEqual([t.id]);
    // A comment that names no agent carries no links.
    await server.addComment(ada, t.id, "Thanks");
    const last = events.filter((e) => e.type === "com.admetos.collab.comment.created").at(-1)!;
    expect(last.data).not.toHaveProperty("links");
    // An edit that newly names an agent addresses it too.
    const c = await server.addComment(bo, t.id, "plain");
    await server.editComment(bo, c.id, `now ${mentionToken("Scout", "agt_scout")}`);
    const edited = events.filter((e) => e.type === "com.admetos.collab.comment.edited").at(-1)!;
    expect((edited.data as { links: unknown[] }).links).toEqual([{ rel: "mentions", urn: "urn:admetos:govern:agent:agt_scout", is: "agent" }]);
  });
});

describe("webhooks on the bus", () => {
  it("publish valid collab events that carry ids, never text", async () => {
    const { server, events } = setup();
    await server.createRoom(ada, { id: "x" });
    const secret = "do not leak this sentence";
    const t = await server.createThread(ada, "x", { body: `${secret} ${mentionToken("Bo", "usr_bo")}` });
    await server.message(scout, "x", { t: "join", connectionId: "conn_agt1" });
    const types = events.map((e) => e.type);
    expect(types).toEqual([
      "com.admetos.collab.room.created",
      "com.admetos.collab.thread.created",
      "com.admetos.collab.notification.created",
      "com.admetos.collab.comment.created",
      "com.admetos.collab.room.entered",
    ]);
    expect(JSON.stringify(events)).not.toContain(secret);
    expect(events.every((e) => e.source === "adm://collab" && e.orgid === ada.orgId)).toBe(true);
    expect(events.at(-1)).toMatchObject({ actortype: "agent", actorid: "agt_scout" });
    expect(events[1]!.subject).toBe(`urn:admetos:collab:thread:org_acme.${t.id}`);
  });

  it("never fail a write when the bus is down", async () => {
    const env = setup();
    const errors: string[] = [];
    const { CollabServer } = await import("../src/server.js");
    const { memoryStore } = await import("../src/store.js");
    const server = new CollabServer({ store: memoryStore(), events: { publish: async () => { throw new Error("down"); } }, onError: (w) => errors.push(w) });
    await server.createRoom(ada, { id: "x" });
    expect(errors).toEqual(["event"]);
    expect(env).toBeTruthy();
  });
});

describe("version history", () => {
  it("snapshots, reads back, and restores as a new edit everyone receives", async () => {
    const { server, a, b } = await roomWithTwo();
    a.doc.getText("body").insert(0, "draft one");
    a.doc.getMap("meta").set("title", "First");
    a.doc.getArray("tags").push(["a"]);
    await a.flush();
    const v = await server.createVersion(ada, "doc-1", "Before rewrite");
    b.doc.getText("body").delete(0, 9);
    b.doc.getText("body").insert(0, "rewritten");
    b.doc.getMap("meta").set("title", "Second");
    b.doc.getMap("meta").set("extra", true);
    b.doc.getArray("tags").push(["b"]);
    await b.flush();
    expect(await server.versionJSON(bo, "doc-1", v.id)).toEqual({ body: "draft one", meta: { title: "First" }, tags: ["a"] });
    expect((await server.listVersions(bo, "doc-1")).map((x) => x.label)).toEqual(["Before rewrite"]);
    await server.restoreVersion(bo, "doc-1", v.id);
    for (const c of [a, b]) {
      expect(c.doc.getText("body").toString()).toBe("draft one");
      expect(c.doc.getMap("meta").toJSON()).toEqual({ title: "First" });
      expect(c.doc.getArray("tags").toJSON()).toEqual(["a"]);
    }
    expect(await server.documentJSON(ada, "doc-1")).toEqual({ body: "draft one", meta: { title: "First" }, tags: ["a"] });
  });

  it("restores a rich text editor's XML fragment", async () => {
    const { server, a } = await roomWithTwo();
    const frag = a.doc.getXmlFragment("prosemirror");
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText("kept")]);
    frag.insert(0, [p]);
    await a.flush();
    const v = await server.createVersion(ada, "doc-1");
    frag.delete(0, 1);
    await a.flush();
    await server.restoreVersion(ada, "doc-1", v.id);
    expect(a.doc.getXmlFragment("prosemirror").toString()).toBe("<paragraph>kept</paragraph>");
  });

  it("reloads the room from storage after a restart, compaction included", async () => {
    const { memoryStore } = await import("../src/store.js");
    const { CollabServer } = await import("../src/server.js");
    const store = memoryStore();
    const first = new CollabServer({ store, compactEvery: 3 });
    await first.createRoom(ada, { id: "x" });
    const d = new Y.Doc();
    let sv = Y.encodeStateVector(d);
    for (const word of ["a", "b", "c", "d", "e"]) {
      d.getText("t").insert(d.getText("t").length, word);
      await first.message(ada, "x", { t: "update", connectionId: "conn_ada1", update: toBase64(Y.encodeStateAsUpdate(d, sv)) });
      sv = Y.encodeStateVector(d);
    }
    expect((await store.loadUpdates(ada.orgId, "x")).length).toBeLessThan(5);
    const second = new CollabServer({ store });
    expect(await second.documentJSON(ada, "x")).toEqual({ t: "abcde" });
  });
});
