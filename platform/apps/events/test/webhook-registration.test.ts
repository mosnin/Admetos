import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_TOKEN_HEADER, WEBHOOK_LIMITS, WebhookPreparation, WebhookStatus, type AccessTokenClaims, type WebhookBinding,
} from "@admetos/contracts";
import { memoryProvider } from "@admetos/sdk/realtime";
import { createApp, type QueueMessage } from "../src/app.js";
import { forget } from "../src/forget.js";
import { memoryQuietTimers } from "../src/quiet.js";
import { importSecretKey } from "../src/secrets.js";
import { handleQueue } from "../src/queue.js";
import { pruneWebhooks } from "../src/webhook-store.js";
import { testD1 } from "./d1.js";

const org = "org_example1", app = "notes", scope = "events:subscribe";
const installation = { id: "inst_sample001", generation: 1 };
const filter = "com.admetos.operate.task.*", endpoint = "https://notes.example.org/events";
const target = { webhookVersion: 1, orgId: org, appId: app, filter, endpoint };
const quiet = { after_seconds: 60, match: { subject: "task-1" } };
const start = 1_800_000_000_000;
const close: (() => void)[] = [];
afterEach(() => { while (close.length) close.pop()!(); });

function fixture() {
  const { raw, d1 } = testD1();
  close.push(() => raw.close());
  const state = { now: start, scopes: [scope], filters: [filter], generation: 1, removed: false,
    identity: "reader", key: true, watches: true, armed: 0, afterObservation: undefined as (() => Promise<void>) | undefined,
    beforeArm: undefined as (() => Promise<void>) | undefined };
  const directory = {
    async grant() {
      const answer = state.removed ? null : { scopes: state.scopes, subscribes: state.filters,
        installation: { ...installation, generation: state.generation } };
      const resume = state.afterObservation;
      state.afterObservation = undefined;
      if (resume) await resume();
      return answer;
    },
    async removedGrant() { return null; },
  };
  const timers = memoryQuietTimers(directory);
  const queue = { async send() {} } as unknown as Queue<QueueMessage>;
  const server = createApp({
    db: d1, queue, realtime: memoryProvider(), now: () => state.now, installations: directory,
    async secretKey() {
      if (!state.key) throw new Error("private store exception");
      return importSecretKey(btoa("fixture-".repeat(4)));
    },
    get quietTimers() {
      return state.watches ? {
        ...timers,
        async arm(a: Parameters<typeof timers.arm>[0]) {
          const suspended = state.beforeArm;
          state.beforeArm = undefined;
          state.armed++;
          if (suspended) await suspended();
          return timers.arm(a);
        },
      } : undefined;
    },
    async verify(): Promise<AccessTokenClaims> {
      const id = state.identity;
      return {
        iss: "https://issuer.test", jti: "test-only", aud: "urn:admetos:events", iat: 1, exp: 2_000_000_000,
        sub: id === "person" ? "usr_test0001" : "client-test", scope: id === "scope" ? "events:publish" : scope,
        client_id: "client-test", app: id === "other" ? "news" : app,
        ...(id === "delegated" && { act: { sub: "agt_sample1" } }),
        org: {
          id: id === "outside" ? "org_example2" : org, slug: "sample", name: "Sample", role: id === "member" ? "member" : "app",
          ...(id !== "legacy" && { installation: id === "next" ? { ...installation, generation: 2 } : installation }),
        },
      };
    },
  });
  async function call(path: string, data?: unknown, headers: Record<string, string> = {}) {
    const response = await server.request("/v1/" + path, {
      method: data === undefined ? "GET" : "POST",
      ...(data !== undefined && { body: JSON.stringify(data) }),
      headers: { authorization: "Bearer fixture", "content-type": "application/json", ...headers },
    });
    const text = await response.text();
    if (response.status !== 201) expect(text.includes("whsec_")).toBe(false);
    expect(text.includes("private store exception")).toBe(false);
    return { status: response.status, cache: response.headers.get("cache-control"), json: JSON.parse(text) as unknown };
  }
  async function prepare(input: object = target) {
    const r = await call("webhooks/prepare", input);
    expect(r.status).toBe(201);
    expect(r.cache).toBe("no-store");
    return WebhookPreparation.parse(r.json);
  }
  const activate = (b: WebhookBinding) => call(`webhooks/${b.id}/activate`, b);
  const get = (b: WebhookBinding) => call("webhooks/" + b.id);
  const retire = (b: WebhookBinding) => call(`webhooks/${b.id}/retire`, b);
  const count = (table: string) => raw.prepare("SELECT count(*) n FROM " + table).get()!.n;
  async function unsubscribe(id: string) {
    const r = await server.request("/v1/subscriptions/" + id, {
      method: "DELETE", headers: { authorization: "Bearer fixture" },
    });
    return r.status;
  }
  return { prepare, call, activate, get, retire, unsubscribe, count, raw, d1, timers, state, queue, directory };
}

describe("staged webhook registration", () => {
  it("keeps the replacement active when a previous grant observation completes late", async () => {
    const h = fixture();
    const { binding: old } = await h.prepare();
    const { binding: pending } = await h.prepare();
    expect((await h.activate(old)).status).toBe(200);
    let fresh: WebhookBinding | undefined;
    h.state.removed = true;
    h.state.afterObservation = async () => {
      h.state.removed = false;
      h.state.generation = 2;
      h.state.identity = "next";
      fresh = (await h.prepare()).binding;
      expect((await h.activate(fresh)).status).toBe(200);
    };
    expect((await h.activate(pending)).status).toBe(403);
    expect(fresh).toBeDefined();
    expect((await h.get(fresh!)).json).toMatchObject({ state: "active" });
    expect(h.count("subscriptions WHERE disabled_at IS NULL")).toBe(1);
  });

  it("keeps a replacement's activation separate from earlier management requests", async () => {
    const h = fixture();
    h.state.identity = "next";
    h.state.generation = 2;
    const { binding } = await h.prepare();
    expect((await h.activate(binding)).status).toBe(200);
    for (const id of ["reader", "person", "legacy"]) {
      h.state.identity = id;
      expect(await h.unsubscribe(binding.id)).toBe(404);
    }
    h.state.identity = "next";
    expect((await h.get(binding)).json).toMatchObject({ state: "active" });
    expect(await h.unsubscribe(binding.id)).toBe(204);
    expect((await h.get(binding)).status).toBe(404);
  });

  it("admits a replacement at capacity without reclaiming an unrelated registration", async () => {
    const h = fixture();
    const full = h.raw.prepare(`INSERT INTO subscriptions (orgid, app, id, filter, endpoint, secret, created_at, webhook_installation)
      VALUES (?, ?, ?, ?, ?, 'sealed', ?, ?)`);
    for (let i = 0; i < WEBHOOK_LIMITS.active; i++) {
      full.run(org, app, "prior_" + i, filter, endpoint, start, JSON.stringify(installation));
    }
    h.state.identity = "next";
    h.state.generation = 2;
    const { binding } = await h.prepare();
    expect((await h.activate(binding)).status).toBe(200);
    expect(h.count("subscriptions WHERE disabled_at IS NULL")).toBe(1);
    for (const ref of [null, { id: "other", generation: 1 }, binding.installation, { ...installation, generation: 3 }]) {
      full.run(org, app, "other_" + String(ref?.generation ?? 0), filter, endpoint, start, ref && JSON.stringify(ref));
    }
    expect((await h.activate((await h.prepare()).binding)).status).toBe(200);
    expect(h.count("subscriptions WHERE disabled_at IS NULL")).toBe(6);
  });

  it("rechecks the installation between two stamped sends in a single queue batch", async () => {
    const h = fixture();
    const { binding } = await h.prepare();
    expect((await h.activate(binding)).status).toBe(200);
    const type = "com.admetos.operate.task.done";
    const results: string[] = [];
    const messages = ["first", "second"].map(eventId => {
      h.raw.prepare(`INSERT INTO events (orgid,id,type,source,publisher_org,publisher_app,envelope,received_at)
        VALUES (?,?,?,'operate',?,'operate',?,?)`).run(org, eventId, type, org,
        JSON.stringify({ id:eventId, orgid:org, type }), start);
      h.raw.prepare(`INSERT INTO held_deliveries (orgid,subscription_id,event_id,held_at,inflight_at)
        VALUES (?,?,?,?,?)`).run(org, binding.id, eventId, start, start);
      return { body: { kind:"deliver", orgid:org, eventId, subscriptionId:binding.id }, attempts:1,
        ack() { results.push("ack"); }, retry() { results.push("retry"); } } as Message<QueueMessage>;
    });
    const posts: string[] = [];
    await handleQueue({messages}, {
      db:h.d1, queue:h.queue, realtime:memoryProvider(), installations:h.directory,
      secretKey:() => importSecretKey(btoa("fixture-".repeat(4))), resolve:async () => ["93.184.216.34"],
      fetch:async (_url, init) => {
        posts.push(JSON.parse(String(init!.body)).id);
        h.state.generation = 2;
        return new Response(null, {status:204});
      },
    });
    expect(results).toEqual(["ack","ack"]);
    expect(posts).toEqual(["first"]);
    expect(h.count("held_deliveries")).toBe(0);
  });

  it("isolates an offer from delivery, listing, enable and every subsequent keyless answer", async () => {
    const h = fixture();
    const { binding, expiresAt } = await h.prepare();
    expect(binding).toMatchObject({ ...target, createdAt: start, installation });
    expect(expiresAt).toBe(start + WEBHOOK_LIMITS.preparationMs);
    expect(h.count("subscriptions")).toBe(0);
    expect(h.count("pending_webhooks WHERE secret LIKE 'v1:%'")).toBe(1);
    expect((await h.call("subscriptions")).json).toEqual({ subscriptions: [] });
    expect((await h.call("subscriptions/" + binding.id + "/enable", {})).status).toBe(404);
    expect(await h.get(binding)).toEqual({ status: 200, cache: "no-store", json: { binding, state: "prepared", expiresAt } });
    const active = { binding, state: "active" };
    for (const response of await Promise.all([h.activate(binding), h.activate(binding)])) {
      expect(response.status).toBe(200);
      expect(WebhookStatus.parse(response.json)).toEqual(active);
    }
    expect(h.count("subscriptions WHERE secret LIKE 'v1:%'")).toBe(1);
    expect(h.count("pending_webhooks")).toBe(0);
    expect((await h.get(binding)).json).toEqual(active);
    expect((await h.activate(binding)).json).toEqual(active);
    expect(await h.retire(binding)).toMatchObject({ status: 200, json: { retired: binding } });
    expect(h.count("subscriptions WHERE secret<>''")).toBe(0);
    expect((await h.get(binding)).status).toBe(404);
    expect((await h.activate(binding)).status).toBe(404);
    expect((await h.call("subscriptions/" + binding.id + "/enable", {})).status).toBe(404);
  });

  it("requires the original client credentials, workspace, current filter and direct app authority", async () => {
    const h = fixture();
    const { binding } = await h.prepare();
    for (const id of ["legacy", "scope", "member", "delegated", "person", "next", "outside", "other"]) {
      h.state.identity = id;
      expect((await h.call("webhooks/prepare", target)).status).toBe(403);
      expect((await h.get(binding)).status).toBe(["next", "outside", "other"].includes(id) ? 404 : 403);
      expect((await h.activate(binding)).status).toBe(403);
      expect((await h.retire(binding)).status).toBe(403);
    }
    h.state.identity = "reader";
    expect((await h.call("webhooks/prepare", target, { [AGENT_TOKEN_HEADER]: "fixture" })).status).toBe(403);
    h.state.filters = ["com.admetos.operate.task.done"];
    expect((await h.activate(binding)).status).toBe(403);
    h.state.filters = [filter];
    h.state.scopes = [];
    expect((await h.activate(binding)).status).toBe(403);
    h.state.scopes = [scope];
    h.state.generation++;
    expect((await h.activate(binding)).status).toBe(403);
    h.state.removed = true;
    expect((await h.activate(binding)).status).toBe(403);
    expect((await h.retire(binding)).status).toBe(200);
    expect(h.count("subscriptions")).toBe(0);
    expect(h.count("pending_webhooks")).toBe(0);
  });

  it("checks exact destinations, quiet match, creation time and version, and refuses unusable service configuration", async () => {
    const h = fixture();
    for (const invalid of [
      { webhookVersion: 2 }, { extra: true }, { filter: "x" }, { endpoint: endpoint + "?x" },
      { endpoint: "https://127.0.0.1/quiet" }, { endpoint: "https://a@notes.example.org/" },
      { endpoint: "https://notes.example.org" }, { quiet: { after_seconds: 60 } },
    ]) expect((await h.call("webhooks/prepare", { ...target, ...invalid })).status).toBe(400);
    expect((await h.call("webhooks/prepare", target, { "content-type": "text/plain" })).status).toBe(400);
    expect((await h.call("webhooks/prepare", { ...target, extra: "A".repeat(17_000) })).status).toBe(400);
    h.state.key = false;
    expect((await h.call("webhooks/prepare", target)).status).toBe(503);
    h.state.key = true;
    h.state.watches = false;
    expect((await h.call("webhooks/prepare", { ...target, quiet })).status).toBe(503);
    h.state.watches = true;
    expect(h.count("pending_webhooks")).toBe(0);
    const { binding } = await h.prepare({ ...target, quiet });
    for (const change of [{ createdAt: start - 1 }, { endpoint: endpoint + "s" }, { quiet: { ...quiet, match: {} } }]) {
      expect((await h.activate({ ...binding, ...change })).status).toBe(412);
      expect((await h.retire({ ...binding, ...change })).status).toBe(412);
    }
    expect((await h.call("webhooks/" + binding.id + "/activate", { ...binding, id: "sub_" + "a".repeat(32) })).status).toBe(400);
    expect(h.state.armed).toBe(0);
    expect(h.count("pending_webhooks")).toBe(1);
  });

  it("arms only at activation and cannot revive a paused, disabled or retired webhook by restating activation", async () => {
    const h = fixture();
    const { binding } = await h.prepare({ ...target, quiet });
    expect(h.timers.states.size).toBe(0);
    expect((await h.activate(binding)).status).toBe(200);
    expect(h.timers.states.size).toBe(1);
    h.state.now += 10_000;
    h.raw.prepare("UPDATE subscriptions SET paused_until=?").run(start);
    expect((await h.activate(binding)).json).toEqual({ binding, state: "paused", pausedUntil: start });
    expect(h.state.armed).toBe(1);
    h.state.generation++;
    expect((await h.call("subscriptions/" + binding.id + "/enable", {})).status).toBe(403);
    expect(await h.timers.fire(h.d1, h.queue, start + 61_000)).toBe(0);
    expect(h.timers.states.size).toBe(0);
    h.raw.prepare("UPDATE subscriptions SET disabled_at=?,disabled_reason='not_granted'").run(start);
    expect((await h.get(binding)).json).toEqual({ binding, state: "disabled", reason: "not_granted", disabledAt: start });
    h.state.generation--;
    expect((await h.activate(binding)).status).toBe(409);
    expect((await h.retire(binding)).status).toBe(200);
  });

  it("rechecks authority when a quiet timer returns after the installation changes", async () => {
    const h = fixture();
    const { binding } = await h.prepare({ ...target, quiet });
    h.state.beforeArm = async () => { h.state.generation = 2; };
    expect((await h.activate(binding)).status).toBe(403);
    expect(h.count("subscriptions")).toBe(0);
    expect(await h.timers.fire(h.d1, h.queue, start + 61_000)).toBe(0);
    expect(h.timers.states.size).toBe(0);
  });

  it("keeps a preparation inactive after losing the key service or a full quiet window during setup", async () => {
    const h = fixture();
    const { binding } = await h.prepare({ ...target, quiet });
    h.state.key = false;
    expect((await h.activate(binding)).status).toBe(503);
    h.state.key = true;
    h.state.watches = false;
    expect((await h.activate(binding)).status).toBe(503);
    h.state.watches = true;
    h.state.beforeArm = async () => { h.state.now += 60_000; };
    expect((await h.activate(binding)).status).toBe(503);
    expect(h.count("subscriptions")).toBe(0);
    expect(await h.timers.fire(h.d1, h.queue, h.state.now)).toBe(0);
    expect(h.timers.states.size).toBe(0);
    expect((await h.activate(binding)).status).toBe(200);
    expect(h.timers.states.size).toBe(1);
    expect(await h.timers.fire(h.d1, h.queue, h.state.now + 60_000)).toBe(1);
  });

  it.each(["retire", "expire"])("observes %s during an outstanding timer request at the final write", async kind => {
    const h = fixture();
    const { binding, expiresAt } = await h.prepare({ ...target, quiet });
    h.state.beforeArm = async () => {
      if (kind === "retire") expect((await h.retire(binding)).status).toBe(200);
      else h.state.now = expiresAt;
    };
    expect((await h.activate(binding)).status).toBe(404);
    expect((await h.get(binding)).status).toBe(404);
    expect(h.count("subscriptions")).toBe(0);
    expect(await h.timers.fire(h.d1, h.queue, expiresAt)).toBe(0);
    expect(h.timers.states.size).toBe(0);
  });

  it("reserves the final preparation in the insert and recognizes exact expiry before bounded cleanup", async () => {
    const h = fixture();
    const { binding, expiresAt } = await h.prepare();
    const copy = h.raw.prepare(`INSERT INTO pending_webhooks
      SELECT ?,orgid,app,webhook_installation,filter,endpoint,quiet,secret,created_at,expires_at
      FROM pending_webhooks WHERE id=?`);
    for (let n = 1; n < 49; n++) copy.run(String(n), binding.id);
    const status = await Promise.all([0, 1].map(() => h.call("webhooks/prepare", target)));
    expect(status.map(r => r.status).sort()).toEqual([201, 409]);
    expect(h.count("pending_webhooks")).toBe(50);
    h.state.now = expiresAt - 1;
    expect((await h.get(binding)).status).toBe(200);
    h.state.now++;
    expect((await h.get(binding)).status).toBe(404);
    expect((await h.activate(binding)).status).toBe(404);
    const next = await h.prepare();
    for (let n = 50; n < 501; n++) copy.run(String(n), binding.id);
    expect(await pruneWebhooks(h.d1, expiresAt)).toBe(500);
    expect(await pruneWebhooks(h.d1, expiresAt)).toBe(1);
    expect((await h.get(next.binding)).status).toBe(200);
    h.raw.prepare("INSERT INTO org_purges(orgid,requested_at,purge_after) VALUES(?,?,?)").run(org, start, expiresAt);
    expect((await h.activate(next.binding)).status).toBe(409);
    expect((await h.call("webhooks/prepare", target)).status).toBe(409);
    await forget(h.d1, expiresAt);
    expect(h.count("pending_webhooks")).toBe(0);
  });
});
