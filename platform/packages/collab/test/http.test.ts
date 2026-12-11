import { describe, expect, it } from "vitest";
import { RoomClient, httpConnection, type FeedSource } from "../src/client.js";
import { collabHandler } from "../src/http.js";
import { PRINCIPAL_HEADER, collabWorker, type CollabEnv } from "../src/cloudflare.js";
import type { Principal } from "../src/rooms.js";
import { ada, bo, setup } from "./helpers.js";

const PEOPLE: Record<string, Principal> = { "tok-ada": ada, "tok-bo": bo };

/** The whole HTTP path offline: fetch goes to the handler, the feed is the memory provider. */
function http() {
  const env = setup();
  const handler = collabHandler(env.server, async (req) => PEOPLE[(req.headers.get("authorization") ?? "").slice(7)] ?? null);
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => handler(new Request(String(input), init))) as typeof fetch;
  const connect = (token: string) =>
    httpConnection({
      baseUrl: "https://collab.test",
      token: async () => token,
      fetch: fetchImpl,
      feedUrl: (t, channel) => `mem://${channel}?token=${t}`,
      openFeed: (url) => {
        const channel = url.slice("mem://".length).split("?")[0]!;
        const src: FeedSource = { onmessage: null, onerror: null, close: () => off() };
        // Frames arrive the way Ably's SSE sends them: the message with its data as a JSON string.
        const off = env.realtime.subscribe(channel, (m) => src.onmessage?.({ data: JSON.stringify({ name: m.name, data: JSON.stringify(m.data) }) }));
        return src;
      },
    });
  return { ...env, handler, connect };
}

describe("over HTTP", () => {
  it("answers 401 without a principal and 404 for an unknown route", async () => {
    const { handler } = http();
    expect((await handler(new Request("https://c/v1/rooms"))).status).toBe(401);
    expect((await handler(new Request("https://c/v2/x", { headers: { authorization: "Bearer tok-ada" } }))).status).toBe(404);
  });

  it("carries rooms, the live document, threads, the inbox and versions", async () => {
    const { connect, handler } = http();
    const create = await handler(new Request("https://c/v1/rooms", { method: "POST", headers: { authorization: "Bearer tok-ada", "content-type": "application/json" }, body: JSON.stringify({ id: "doc-9" }) }));
    expect(create.status).toBe(201);
    const ca = connect("tok-ada");
    const cb = connect("tok-bo");
    const a = new RoomClient(ca, "doc-9", { heartbeatMs: 0 });
    const b = new RoomClient(cb, "doc-9", { heartbeatMs: 0 });
    await a.connect();
    await b.connect();
    a.doc.getText("t").insert(0, "over the wire");
    await a.flush();
    expect(b.doc.getText("t").toString()).toBe("over the wire");

    const t = await ca.api.createThread("doc-9", { body: "@[Bo](usr_bo) look" });
    await cb.api.addComment(t.id, "seen");
    await cb.api.react(t.comments[0]!.id, "+1", true);
    expect((await cb.api.listThreads("doc-9"))[0]!.comments.map((c) => c.body)).toEqual(["@[Bo](usr_bo) look", "seen"]);
    expect((await cb.api.inbox()).length).toBe(1);
    await cb.api.markRead("all");
    expect((await cb.api.inbox())[0]!.readAt).toBeDefined();
    await cb.api.setResolved(t.id, true);
    expect(await cb.api.listThreads("doc-9", { resolved: false })).toEqual([]);

    const v = await ca.api.createVersion("doc-9", "v1");
    a.doc.getText("t").insert(0, "changed ");
    await a.flush();
    await cb.api.restoreVersion("doc-9", v.id);
    expect(a.doc.getText("t").toString()).toBe("over the wire");
    expect((await cb.api.listVersions("doc-9")).map((x) => x.label)).toEqual(["v1"]);
    await expect(cb.api.editComment(t.comments[0]!.id, "mine now")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("collabWorker", () => {
  it("verifies, replaces any client-sent principal header, and routes by org and room", async () => {
    const seen: { name: string; principal: string | null }[] = [];
    const ns = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        fetch: async (req: Request) => {
          seen.push({ name, principal: req.headers.get(PRINCIPAL_HEADER) });
          return new Response("{}");
        },
      }),
    };
    const env = { COLLAB_ROOM: ns } as unknown as CollabEnv;
    const worker = collabWorker({ verify: async (req) => (req.headers.get("authorization") === "Bearer ok" ? ada : null) });
    const forged = JSON.stringify({ ...ada, role: "owner" });
    expect((await worker.fetch(new Request("https://c/v1/rooms/doc-1", { headers: { [PRINCIPAL_HEADER]: forged } }), env)).status).toBe(401);
    await worker.fetch(new Request("https://c/v1/rooms/doc-1/messages", { method: "POST", headers: { authorization: "Bearer ok", [PRINCIPAL_HEADER]: forged }, body: "{}" }), env);
    await worker.fetch(new Request("https://c/v1/inbox", { headers: { authorization: "Bearer ok" } }), env);
    expect(seen.map((s) => s.name)).toEqual(["org_acme/doc-1", "org_acme/_org"]);
    expect(JSON.parse(seen[0]!.principal!)).toEqual(ada);
  });
});
