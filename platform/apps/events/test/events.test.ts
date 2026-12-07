import { beforeEach, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { WEBHOOK_SIGNATURE_HEADER, type EventEnvelope, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier, createEvent, memoryProvider, verifyWebhook } from "@admetos/sdk";
import { createApp, type QueueMessage } from "../src/app.js";
import { handleQueue } from "../src/queue.js";
import { checkWebhookEndpoint } from "../src/ssrf.js";
import { testD1 } from "./d1.js";

const ISS = "https://accounts.admetos.com";
const ORG_A = { id: "org_aaaaaaaa", slug: "acme", name: "Acme", role: "admin" as const };
const ORG_B = { id: "org_bbbbbbbb", slug: "globex", name: "Globex", role: "admin" as const };

const keyPair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }] });

async function token(opts: { app: string; org: OrgClaim; scope: string; aud?: string }) {
  return new SignJWT({ client_id: opts.app, scope: opts.scope, org: opts.org })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISS)
    .setAudience(opts.aud ?? "events")
    .setSubject("usr_tester01")
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keyPair.privateKey);
}

function ev(app: string, orgid: string, extra: Partial<EventEnvelope> = {}): EventEnvelope {
  return createEvent({
    source: `adm://${app}`,
    type: `com.admetos.${app}.task.created`,
    orgid,
    actortype: "user",
    actorid: "usr_tester01",
    data: { title: "Write the brief" },
    ...extra,
  });
}

type Sent = { body: QueueMessage; attempts: number };

function harness() {
  const { d1, raw } = testD1();
  const sent: Sent[] = [];
  const queue = {
    async send(body: QueueMessage) {
      sent.push({ body, attempts: 1 });
    },
    async sendBatch(msgs: Iterable<{ body: QueueMessage }>) {
      for (const m of msgs) sent.push({ body: m.body, attempts: 1 });
    },
  } as unknown as Queue<QueueMessage>;
  const realtime = memoryProvider();
  const verifier = admetosVerifier({ issuer: ISS, audience: "events", jwks });
  const app = createApp({ db: d1, queue, realtime, verify: (t) => verifier.verifyAccessToken(t) });

  const posts: { url: string; body: string; signature: string | null }[] = [];
  let respond: (url: string) => Response = () => new Response("ok");
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    posts.push({ url: String(input), body: String(init?.body), signature: headers.get(WEBHOOK_SIGNATURE_HEADER) });
    return respond(String(input));
  }) as typeof fetch;

  async function call(method: string, path: string, tok: string | null, body?: unknown) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (tok) headers.authorization = `Bearer ${tok}`;
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }

  /** Run every queued message once; returns what was acked and retried. */
  async function drainOnce() {
    const batch = sent.splice(0, sent.length);
    const outcome: { acked: QueueMessage[]; retried: { body: QueueMessage; delaySeconds: number | undefined }[] } = { acked: [], retried: [] };
    const messages = batch.map((m, i) => ({
      id: String(i),
      timestamp: new Date(),
      body: m.body,
      attempts: m.attempts,
      ack: () => outcome.acked.push(m.body),
      retry: (o?: { delaySeconds?: number }) => outcome.retried.push({ body: m.body, delaySeconds: o?.delaySeconds }),
    })) as unknown as Message<QueueMessage>[];
    await handleQueue({ messages }, { db: d1, queue, realtime, fetch: fakeFetch });
    return outcome;
  }
  async function drain() {
    while (sent.length) await drainOnce();
  }

  return {
    raw, sent, realtime, posts, call, drain, drainOnce,
    setResponse: (fn: (url: string) => Response) => (respond = fn),
  };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe("publish", () => {
  it("accepts, persists and enqueues a valid event", async () => {
    const e = ev("operate", ORG_A.id);
    const r = await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    expect(r.status).toBe(200);
    expect(r.json.accepted).toEqual([e.id]);
    const row = h.raw.prepare("SELECT orgid, type, publisher_app FROM events WHERE id = ?").get(e.id);
    expect(row).toMatchObject({ orgid: ORG_A.id, type: e.type, publisher_app: "operate" });
    expect(h.sent.map((m) => m.body)).toEqual([{ kind: "fanout", orgid: ORG_A.id, id: e.id }]);
  });

  it("is idempotent on (org, id)", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", tok, { events: [e] });
    const again = await h.call("POST", "/v1/events", tok, { events: [e] });
    expect(again.status).toBe(200);
    expect(again.json.accepted).toEqual([e.id]);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 1 });
    expect(h.sent).toHaveLength(1);
  });

  it("refuses an id another publisher already used", async () => {
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    const other = { ...ev("stored", ORG_A.id), id: e.id };
    const r = await h.call("POST", "/v1/events", await token({ app: "stored", org: ORG_A, scope: "events:publish" }), { events: [other] });
    expect(r.status).toBe(409);
  });

  it("refuses a spoofed type or source", async () => {
    const tok = await token({ app: "marketer", org: ORG_A, scope: "events:publish" });
    const spoofType = ev("operate", ORG_A.id, { source: "adm://marketer" });
    const spoofSource = ev("marketer", ORG_A.id, { source: "adm://operate" });
    expect((await h.call("POST", "/v1/events", tok, { events: [spoofType] })).status).toBe(403);
    expect((await h.call("POST", "/v1/events", tok, { events: [spoofSource] })).status).toBe(403);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });

  it("refuses publishing into another org without consent, accepts with an active grant", async () => {
    const pub = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const bare = ev("operate", ORG_B.id);
    expect((await h.call("POST", "/v1/events", pub, { events: [bare] })).status).toBe(403);

    const admin = await token({ app: "console", org: ORG_B, scope: "org:admin" });
    const grant = await h.call("POST", "/v1/consents", admin, { granteeOrgId: ORG_A.id, granteeApp: "operate", filter: "com.admetos.operate.*" });
    expect(grant.status).toBe(201);
    const consentid = String(grant.json.id);

    const withConsent = ev("operate", ORG_B.id, { consentid });
    const ok = await h.call("POST", "/v1/events", pub, { events: [withConsent] });
    expect(ok.status).toBe(200);
    expect(h.raw.prepare("SELECT orgid, publisher_org FROM events WHERE id = ?").get(withConsent.id)).toMatchObject({
      orgid: ORG_B.id,
      publisher_org: ORG_A.id,
    });

    // A grant for a different app, or a revoked grant, does not count.
    const stored = await token({ app: "stored", org: ORG_A, scope: "events:publish" });
    expect((await h.call("POST", "/v1/events", stored, { events: [ev("stored", ORG_B.id, { consentid })] })).status).toBe(403);
    expect((await h.call("DELETE", `/v1/consents/${consentid}`, admin)).status).toBe(204);
    expect((await h.call("POST", "/v1/events", pub, { events: [ev("operate", ORG_B.id, { consentid })] })).status).toBe(403);
  });

  it("requires a valid token and the events:publish scope", async () => {
    const e = ev("operate", ORG_A.id);
    expect((await h.call("POST", "/v1/events", null, { events: [e] })).status).toBe(401);
    const wrongAud = await token({ app: "operate", org: ORG_A, scope: "events:publish", aud: "stored" });
    expect((await h.call("POST", "/v1/events", wrongAud, { events: [e] })).status).toBe(401);
    const noScope = await token({ app: "operate", org: ORG_A, scope: "events:subscribe" });
    expect((await h.call("POST", "/v1/events", noScope, { events: [e] })).status).toBe(403);
  });

  it("rejects invalid and oversize envelopes", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const e = ev("operate", ORG_A.id);
    expect((await h.call("POST", "/v1/events", tok, { events: [{ ...e, specversion: "0.3" }] })).status).toBe(400);
    expect((await h.call("POST", "/v1/events", tok, { events: [] })).status).toBe(400);
    expect((await h.call("POST", "/v1/events", tok, { events: Array.from({ length: 101 }, () => e) })).status).toBe(400);
    const big = { ...e, data: { blob: "x".repeat(70 * 1024) } };
    expect((await h.call("POST", "/v1/events", tok, { events: [big] })).status).toBe(400);
    expect(h.raw.prepare("SELECT count(*) AS n FROM events").get()).toMatchObject({ n: 0 });
  });
});

describe("cursor read", () => {
  it("returns only the caller's org, in arrival order, with type filter and cursor", async () => {
    const a = await token({ app: "operate", org: ORG_A, scope: "events:publish" });
    const b = await token({ app: "operate", org: ORG_B, scope: "events:publish" });
    const a1 = ev("operate", ORG_A.id);
    const a2 = ev("operate", ORG_A.id, { type: "com.admetos.operate.doc.updated" });
    const b1 = ev("operate", ORG_B.id);
    await h.call("POST", "/v1/events", a, { events: [a1, a2] });
    await h.call("POST", "/v1/events", b, { events: [b1] });

    const reader = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const all = await h.call("GET", "/v1/events", reader);
    expect((all.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a1.id, a2.id]);

    const after = await h.call("GET", `/v1/events?after=${a1.id}`, reader);
    expect((after.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a2.id]);

    const typed = await h.call("GET", "/v1/events?type=com.admetos.operate.task.*", reader);
    expect((typed.json.events as EventEnvelope[]).map((e) => e.id)).toEqual([a1.id]);

    // Another org's id is not a cursor here.
    expect((await h.call("GET", `/v1/events?after=${b1.id}`, reader)).status).toBe(400);
    expect((await h.call("GET", "/v1/events", await token({ app: "stored", org: ORG_A, scope: "events:publish" }))).status).toBe(403);
  });
});

describe("subscriptions", () => {
  it("refuses non-https and private endpoints", async () => {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    for (const endpoint of [
      "http://hooks.example.com/x",
      "https://localhost/x",
      "https://10.0.0.5/x",
      "https://169.254.169.254/latest",
      "https://192.168.1.10/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://[::ffff:10.0.0.1]/x",
      "https://2130706433/x",
      "https://user:pw@hooks.example.com/x",
    ]) {
      const r = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.*", endpoint });
      expect(r.status, endpoint).toBe(400);
    }
    expect(checkWebhookEndpoint("https://hooks.example.com/admetos").ok).toBe(true);
  });

  it("creates, lists (without the secret) and deletes per org and app", async () => {
    const tok = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const created = await h.call("POST", "/v1/subscriptions", tok, { filter: "com.admetos.operate.*", endpoint: "https://hooks.example.com/a" });
    expect(created.status).toBe(201);
    expect(String(created.json.secret)).toMatch(/^whsec_[0-9a-f]{64}$/);
    const list = await h.call("GET", "/v1/subscriptions", tok);
    expect(list.json.subscriptions).toEqual([expect.not.objectContaining({ secret: expect.anything() })]);

    const otherOrg = await token({ app: "stored", org: ORG_B, scope: "events:subscribe" });
    expect((await h.call("GET", "/v1/subscriptions", otherOrg)).json.subscriptions).toEqual([]);
    expect((await h.call("DELETE", `/v1/subscriptions/${created.json.id}`, otherOrg)).status).toBe(404);
    expect((await h.call("DELETE", `/v1/subscriptions/${created.json.id}`, tok)).status).toBe(204);
    expect((await h.call("GET", "/v1/subscriptions", tok)).json.subscriptions).toEqual([]);
  });
});

describe("queue consumer", () => {
  async function setup() {
    const sub = await token({ app: "stored", org: ORG_A, scope: "events:subscribe" });
    const match = await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.operate.task.*", endpoint: "https://hooks.example.com/match" });
    await h.call("POST", "/v1/subscriptions", sub, { filter: "com.admetos.govern.*", endpoint: "https://hooks.example.com/other" });
    const otherOrg = await token({ app: "stored", org: ORG_B, scope: "events:subscribe" });
    await h.call("POST", "/v1/subscriptions", otherOrg, { filter: "com.admetos.*", endpoint: "https://hooks.example.com/org-b" });
    const e = ev("operate", ORG_A.id);
    await h.call("POST", "/v1/events", await token({ app: "operate", org: ORG_A, scope: "events:publish" }), { events: [e] });
    return { e, secret: String(match.json.secret) };
  }

  it("delivers a verifiable signed webhook to matching subscriptions of the same org only", async () => {
    const { e, secret } = await setup();
    await h.drain();
    expect(h.posts.map((p) => p.url)).toEqual(["https://hooks.example.com/match"]);
    const post = h.posts[0]!;
    await expect(verifyWebhook(secret, post.body, post.signature)).resolves.toBeUndefined();
    await expect(verifyWebhook("whsec_wrong", post.body, post.signature)).rejects.toThrow();
    expect(JSON.parse(post.body)).toMatchObject({ id: e.id, orgid: ORG_A.id });
    expect(h.raw.prepare("SELECT ok, status, attempt FROM deliveries").all()).toEqual([
      expect.objectContaining({ ok: 1, status: 200, attempt: 1 }),
    ]);
  });

  it("publishes to the org and app realtime channels", async () => {
    const { e } = await setup();
    await h.drain();
    expect(h.realtime.messages.map((m) => m.channel).sort()).toEqual([`org:${ORG_A.id}:app:operate`, `org:${ORG_A.id}:events`]);
    expect(h.realtime.messages[0]!.data).toMatchObject({ id: e.id, type: e.type });
  });

  it("retries a failing endpoint with backoff and records each attempt", async () => {
    await setup();
    h.setResponse(() => new Response("down", { status: 500 }));
    await h.drainOnce(); // fanout
    const first = await h.drainOnce(); // deliver attempt 1
    expect(first.retried).toEqual([{ body: expect.objectContaining({ kind: "deliver" }), delaySeconds: 30 }]);
    expect(first.acked).toEqual([]);
    expect(h.raw.prepare("SELECT ok, status FROM deliveries").all()).toEqual([expect.objectContaining({ ok: 0, status: 500 })]);
  });

  it("does not fail the event when realtime fails", async () => {
    await setup();
    h.realtime.publish = async () => {
      throw new Error("ably down");
    };
    const fan = await h.drainOnce();
    expect(fan.retried).toEqual([]);
    expect(fan.acked).toHaveLength(1);
    await h.drain();
    expect(h.posts).toHaveLength(1);
  });
});

describe("realtime token", () => {
  it("issues for own-org channels and refuses another org's", async () => {
    const tok = await token({ app: "operate", org: ORG_A, scope: "realtime:subscribe" });
    const ok = await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_A.id}:events`] });
    expect(ok.status).toBe(200);
    expect(ok.json.token).toBeTruthy();
    const bad = await h.call("POST", "/v1/realtime/token", tok, { channels: [`org:${ORG_A.id}:events`, `org:${ORG_B.id}:events`] });
    expect(bad.status).toBe(403);
    const noScope = await token({ app: "operate", org: ORG_A, scope: "events:subscribe" });
    expect((await h.call("POST", "/v1/realtime/token", noScope, { channels: [`org:${ORG_A.id}:events`] })).status).toBe(403);
  });
});

describe("consent administration", () => {
  it("requires org:admin and an admin role", async () => {
    const body = { granteeOrgId: ORG_A.id, granteeApp: "operate", filter: "com.admetos.operate.*" };
    expect((await h.call("POST", "/v1/consents", await token({ app: "console", org: ORG_B, scope: "events:publish" }), body)).status).toBe(403);
    const member = { ...ORG_B, role: "member" as const };
    expect((await h.call("POST", "/v1/consents", await token({ app: "console", org: member, scope: "org:admin" }), body)).status).toBe(403);
  });
});
