import { describe, expect, it, vi } from "vitest";
import type { EventEnvelope } from "@admetos/contracts";
import { signWebhook } from "@admetos/sdk";
import {
  consumerWorker, type ConsumerAccess, type ConsumerBinding, type ConsumerWorkerOptions, type InboxAddress,
} from "@admetos/sdk/consumers";
import { address } from "@admetos/sdk/geometry";
import { webhookInbox } from "@admetos/sdk/inbox";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { memoryStore, storeKey, type Transaction } from "@admetos/sdk/storage";
import { app, urn } from "./sdk-fixture.js";

const { manifest } = app;
const orgId = "org_test0001", filter = "com.admetos.demo.profile.*";
const endpoint = "https://demo.example/hook", secret = "signed-in-test-only";
const binding: ConsumerBinding = {
  consumerVersion: 1, id: "con_" + "8".repeat(32), name: "profiles", createdAt: 1000,
  appId: manifest.id, orgId, filter, leaseSeconds: 60, maxAttempts: 3,
};
const grant = { installationId: "app-lifetime", revision: 4 };
const current = (): ConsumerAccess => ({ grant, binding, filters: [filter] });
const lag = { pending: 0, capped: false, inFlight: 1, delayed: 0, deadLettered: 0, oldestPendingAgeMs: null };
const token = "local-worker-credential";
const delivery = (n: number, subject?: string, attempt = 1) => ({
  id: `${n}.0000abcdef00000${attempt}`, attempt,
  event: {
    specversion: "1.0", orgid: orgId, source: "adm://demo", type: "com.admetos.demo.profile.changed", subject,
    actortype: "system", actorid: "demo", id: `test-message-${n}`, time: "2026-12-27T01:00:00Z", data: { value: n },
  },
});
const first = delivery(1, urn);
const page = (...events: ReturnType<typeof delivery>[]) => Response.json({ full: false, contended: false, lag, binding, events });
const ack = (...acked: string[]) => Response.json({ binding, acked, stale: [] });
const nack = (...nacked: string[]) => Response.json({ binding, nacked, stale: [] });
const key = (id = first.event.id, name = "app") => storeKey("inbox", binding.appId, name, orgId, id);
function apply(tx: Transaction, event: EventEnvelope) {
  if (!Object.isFrozen(event) || !Object.isFrozen(event.data) || event.datacontenttype !== "application/json") {
    throw new Error("Expected immutable normalized data");
  }
  tx.put("app/count", String(Number(tx.get("app/count") ?? 0) + 1));
}

async function signed(event: unknown, key = secret) {
  const body = JSON.stringify(event);
  return new Request(endpoint, {
    method: "POST", body,
    headers: { "content-type": "application/cloudevents+json", "admetos-signature": await signWebhook(key, body) },
  });
}
const webhook = { manifest, endpoint, apply, current: () => grant,
  lookup: () => ({ installationId: grant.installationId, orgId, filter, secret }) };

function bus(...responses: (Response | Error | (() => Promise<Response>))[]) {
  const requests: { path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    requests.push({ path: String(url).split("/").at(-1)!, body: JSON.parse(String(init?.body)) });
    const value = responses.shift();
    if (value instanceof Error || !value) throw value ?? new Error("Unexpected fetch");
    return typeof value === "function" ? value() : value;
  };
  const store = memoryStore();
  const options = { fetch, store, token, manifest, binding, grant, current, apply };
  const read = (k = "app/count") => store.transaction(tx => tx.get(k));
  return { options, store, requests, read };
}

describe("one inbox for both delivery paths", () => {
  it.each(["webhook", "pull", "together"])("makes exactly one local change, %s first", async order => {
    const { options, store, read } = bus(page(first), ack(first.id));
    const inbox = webhookInbox({ ...webhook, store });
    const worker = consumerWorker(options);
    const request = await signed(first.event);
    const web = () => inbox.fetch(request);
    const pull = () => worker.run();
    const [reply, result] = await Promise.all([
      order === "pull" ? undefined : web(), order === "webhook" ? undefined : pull(),
    ]);
    const status = reply ?? await web();
    const pass = result ?? await pull();
    expect(status.status).toBe(204);
    expect(pass.results[0]).toEqual({
      eventId: first.event.id, attempt: 1, local: order === "together" ? expect.stringMatching(/^(applied|duplicate)$/) :
        order === "webhook" ? "duplicate" : "applied", action: "ack", settlement: "accepted",
    });
    expect(read()).toBe("1");
    expect(read(key())).toBeTruthy();
  });

  it("uses the original authenticated envelope for conflicts and keeps logical consumers separate", async () => {
    const changed = { ...first, event: { ...first.event, extension: "different" } };
    const { options, store, read, requests } = bus(page(changed), nack(first.id), page(changed), ack(first.id));
    expect((await webhookInbox({ ...webhook, store }).fetch(await signed(first.event))).status).toBe(204);
    const result = await consumerWorker(options).run();
    expect(result.results[0]).toMatchObject({ local: "conflict", action: "nack", settlement: "accepted" });
    expect(requests[1]).toEqual({ path: "nack", body: { ids: [first.id], delaySeconds: 5 } });
    const other = await consumerWorker({ ...options, consumer: "search" }).run();
    expect(other.results[0]?.local).toBe("applied");
    expect(read()).toBe("2");
    expect(read(key(first.event.id, "search"))).not.toBe(read(key()));
  });

  it("routes after authentication by full subject or stable event identity on both paths", async () => {
    const events = [first, delivery(2, "opaque"), delivery(3), delivery(4, "")];
    const { options: { store: _, ...options } } = bus(page(...events), ack(...events.map(e => e.id)));
    const targets: InboxAddress[] = [];
    const stores = events.map(() => memoryStore());
    const ownerFor = (target: InboxAddress) => {
      if (!Object.isFrozen(target)) throw new Error("Mutable target");
      targets.push(target);
      const i = target.kind === "record" ? 0 : target.kind === "event" ? 2 : target.subject ? 1 : 3;
      return { store: stores[i]! };
    };
    const web = webhookInbox({ ...webhook, ownerFor });
    expect((await web.fetch(await signed(first.event, "wrong"))).status).toBe(401);
    expect(targets).toEqual([]);
    const pass = await consumerWorker({ ...options, ownerFor }).run();
    expect(pass.results.map(r => r.local)).toEqual(events.map(() => "applied"));
    for (const e of events) expect((await web.fetch(await signed(e.event))).status).toBe(204);
    const expected = [
      { kind: "record", ...address(orgId, urn) }, { kind: "subject", orgId, subject: "opaque" },
      { kind: "event", orgId, eventId: events[2]!.event.id }, { kind: "subject", orgId, subject: "" },
    ];
    expect(targets).toEqual([...expected, ...expected]);
    for (const [i, store] of stores.entries()) {
      expect(store.transaction(tx => tx.get("app/count"))).toBe("1");
      expect(store.transaction(tx => tx.get(key(events[i]!.event.id)))).toBeTruthy();
    }
    expect(() => consumerWorker({ ...options, ownerFor, store: stores[0]! })).toThrow(TypeError);
  });
});

describe("the access decision belongs to the local commit", () => {
  it("checks installation changes that arrived while Events was responding", async () => {
    const local = lifecycle(app);
    const input = { orgId, accountsId: "ins_test0001", scopes: ["events:subscribe"] as const };
    const { store, options, read, requests } = bus(async () => {
      store.transaction(tx => local.install(tx, { ...input, expectedRevision: 1 }));
      return page(first);
    }, page(first), ack(first.id));
    const initial = store.transaction(tx => local.install(tx, { ...input, expectedRevision: 0 }));
    const readAccess: ConsumerWorkerOptions["current"] = (tx, org, name) => {
      if (name !== binding.name || org !== orgId) return null;
      return { binding, grant: local.grant(tx, org, "events:subscribe"), filters: [filter] };
    };
    const old = consumerWorker({ ...options, grant: initial, current: readAccess });
    expect((await old.run()).results[0]).toMatchObject({ local: "withdrawn", action: "none", settlement: "not_sent" });
    expect(read(key())).toBeUndefined();
    expect(requests).toHaveLength(1);
    const revised = store.transaction(tx => local.grant(tx, orgId))!;
    expect(revised).toEqual({ ...initial, revision: 2 });
    const worker = consumerWorker({ ...options, grant: revised, current: readAccess });
    expect((await worker.run()).results[0]?.local).toBe("applied");
    expect(read()).toBe("1");
  });

  it("refuses a narrowed grant, replaced binding or new lifetime, including for an earlier commit", async () => {
    const denied: (ConsumerAccess | null)[] = [
      null, { ...current(), grant: null }, { ...current(), grant: { ...grant, installationId: "another" } },
      { ...current(), binding: { ...binding, id: "con_" + "9".repeat(32) } },
      { ...current(), binding: { ...binding, filter: "com.admetos.demo.*" } },
      { ...current(), filters: ["com.admetos.demo.profile.changed"] },
      { ...current(), filters: [] }, { ...current(), filters: ["invalid", filter] },
      { ...current(), filters: Array(51).fill(filter) },
    ];
    const { options, requests, read } = bus(page(first), ack(first.id), ...denied.map(() => page(first, delivery(2))));
    let local: ConsumerAccess | null = current();
    const worker = consumerWorker({ ...options, current: () => local });
    expect((await worker.run()).results[0]?.settlement).toBe("accepted");
    for (local of denied) {
      const pass = await worker.run();
      expect(pass.results.map(r => [r.local, r.settlement])).toEqual([["withdrawn", "not_sent"], ["withdrawn", "not_sent"]]);
    }
    expect(requests).toHaveLength(2 + denied.length);
    expect(read()).toBe("1");
  });

  it("supports a worker without an HTTP endpoint and checks declared scope, filter, lifetime and local policy", async () => {
    const { options, requests } = bus(page(first), ack(first.id));
    const workerOnly = { ...manifest, events: { ...manifest.events, subscribes: [], consumes: ["com.admetos.demo.*"] } };
    for (const change of [
      { manifest: { ...manifest, id: "elsewhere" } },
      { manifest: { ...manifest, auth: { ...manifest.auth, scopes: [] } } },
      { manifest: { ...workerOnly, events: { ...workerOnly.events, consumes: [] } } },
      { binding: { ...binding, filter: "com.admetos.*" } },
      { consumer: "" }, { consumer: "a".repeat(129) }, { grant: { ...grant, revision: 0 } },
      { retryDelaySeconds: -1 }, { retryDelaySeconds: 3601 }, { retryDelaySeconds: 0.1 },
    ]) expect(() => consumerWorker({ ...options, ...change })).toThrow(/invalid_argument/);
    expect(requests).toHaveLength(0);
    const pinned = { ...grant };
    const worker = consumerWorker({ ...options, manifest: workerOnly, grant: pinned });
    workerOnly.events.consumes.length = 0;
    pinned.revision++;
    expect((await worker.run()).results[0]?.settlement).toBe("accepted");
  });
});

describe("independent commits and explicit settlements", () => {
  it("rolls back exceptions, partitions outcomes and distinguishes accepted changes from old leases", async () => {
    const two = delivery(2), three = delivery(3), four = delivery(4);
    const { options, requests, read } = bus(page(first, two, three, four),
      Response.json({ binding, acked: [three.id], stale: [first.id] }),
      Response.json({ binding, nacked: [two.id], stale: [four.id] }));
    const worker = consumerWorker({ ...options, retryDelaySeconds: 0, apply(tx, event) {
      apply(tx, event);
      if (event.id === two.event.id || event.id === four.event.id) throw new Error("private diagnostic");
    } });
    const pass = await worker.run({ max: 4, leaseSeconds: 30 });
    expect(pass.results.map(r => [r.local, r.action, r.settlement])).toEqual([
      ["applied", "ack", "stale"], ["failed", "nack", "accepted"], ["applied", "ack", "accepted"], ["failed", "nack", "stale"],
    ]);
    expect(requests).toEqual([
      { path: "pull", body: { max: 4, leaseSeconds: 30 } }, { path: "ack", body: { ids: [first.id, three.id] } },
      { path: "nack", body: { ids: [two.id, four.id], delaySeconds: 0 } },
    ]);
    expect(read()).toBe("2");
    expect(read(key(two.event.id))).toBeUndefined();
    expect(JSON.stringify(pass)).not.toMatch(/private|abcdef|credential|data|org_test/);
  });

  it("does not acknowledge ambiguous work and finds a duplicate on redelivery", async () => {
    const retry = delivery(1, urn, 2);
    const { options, read, requests } = bus(page(first), new Error("private reason"), page(retry), ack(retry.id));
    const worker = consumerWorker(options);
    const pass = await worker.run();
    expect(pass.results[0]).toMatchObject({ local: "applied", settlement: "unconfirmed", error: "unavailable" });
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(pass)).not.toContain("private");
    expect((await worker.run()).results[0]).toMatchObject({ local: "duplicate", settlement: "accepted", attempt: 2 });
    expect(read()).toBe("1");
  });

  it("never calls a missing, partial or inconsistent receipt an acceptance", async () => {
    for (const response of [
      ack(), Response.json({ binding, acked: [first.id], stale: [first.id] }),
      Response.json({ binding, acked: [first.id], stale: [], message: token }),
      Response.json({ binding: { ...binding, id: "con_" + "b".repeat(32) }, acked: [first.id], stale: [] }),
    ]) {
      const { options, requests } = bus(page(first), response);
      const pass = await consumerWorker(options).run();
      expect(pass.results[0]).toMatchObject({ settlement: "unconfirmed", error: "invalid_response" });
      expect(requests).toHaveLength(2);
    }
  });

  it("stops further sends on a service refusal or missing token", async () => {
    const { options, requests } = bus(page(first, delivery(2)), new Response(null, { status: 429, headers: { "retry-after": "3" } }));
    const pass = await consumerWorker({ ...options, apply(tx, e) {
      if (!e.subject) throw new Error("unroutable");
      apply(tx, e);
    } }).run();
    expect(requests).toHaveLength(2);
    expect(pass.results[0]).toMatchObject({ settlement: "unconfirmed", error: "rate_limited", retryAfterMs: 3000 });
    expect(pass.results[1]).toMatchObject({ action: "nack", settlement: "not_sent" });
    let n = 0;
    const other = bus(page(first));
    const noToken = await consumerWorker({ ...other.options, token: () => n++ === 0 ? token : "" }).run();
    expect(noToken.results[0]).toMatchObject({ settlement: "not_sent", error: "unauthenticated" });
    expect(other.requests).toHaveLength(1);
  });
});

describe("transaction scope and stopping a pass", () => {
  it("rolls back a thenable and closes the callback's transaction even if the callback resumes", async () => {
    const { read, options, requests } = bus(page(first), nack(first.id), page(first), nack(first.id));
    let late = false;
    const pass = await consumerWorker({ ...options, async apply(tx, event) {
      apply(tx, event);
      await 0;
      try { tx.put("app/late", "1"); } catch { late = true; }
      throw new Error("observed");
    } }).run();
    expect(pass.results[0]).toMatchObject({ local: "failed", settlement: "accepted", action: "nack" });
    expect(late).toBe(true);
    const asyncAccess = (async () => current()) as unknown as typeof current;
    expect((await consumerWorker({ ...options, current: asyncAccess }).run()).results[0]?.local).toBe("failed");
    expect(requests.map(r => r.path)).toEqual(["pull", "nack", "pull", "nack"]);
    for (const k of ["app/count", "app/late", key()]) expect(read(k)).toBeUndefined();
  });

  it("treats a late alarm failure as unconfirmed local work even if the store committed", async () => {
    const { read, options } = bus(page(first), nack(first.id), page(first), ack(first.id));
    let aligned = false;
    const worker = consumerWorker({ ...options, alarms: { async protect(work) {
      const result = await work();
      if (!aligned) { aligned = true; throw new Error("alarm lost"); }
      return result;
    } } });
    expect((await worker.run()).results[0]).toMatchObject({ local: "failed", action: "nack" });
    expect(read()).toBe("1");
    expect((await worker.run()).results[0]).toMatchObject({ local: "duplicate", action: "ack" });
    expect(read()).toBe("1");
  });

  it("rejects before a valid batch and passes no unauthenticated work to an owner", async () => {
    const foreign = { ...first, event: { ...first.event, orgid: "org_other000" } };
    const { options: { store, ...options }, requests } = bus(page(foreign), new Error("lost pull"), page());
    const ownerFor = vi.fn(() => ({ store }));
    const worker = consumerWorker({ ...options, ownerFor });
    await expect(worker.run({ signal: AbortSignal.abort("private") })).rejects.toMatchObject({ code: "aborted", sent: false });
    expect(requests).toHaveLength(0);
    await expect(worker.run()).rejects.toMatchObject({ code: "invalid_response", sent: true });
    await expect(worker.run()).rejects.toMatchObject({ code: "unavailable", sent: true });
    expect(await worker.run()).toEqual({ full: false, contended: false, lag, results: [] });
    expect(ownerFor).not.toHaveBeenCalled();
    expect(requests).toHaveLength(3);
  });

  it("rolls back on cancellation in the reducer and starts no more work", async () => {
    const { read, options, requests } = bus(page(first, delivery(2)));
    const abort = new AbortController();
    const pass = await consumerWorker({ ...options, apply(tx, e) {
      apply(tx, e);
      abort.abort("private");
    } }).run({ signal: abort.signal });
    expect(pass.stopped).toBe("aborted");
    expect(pass.results.map(r => r.local)).toEqual(["failed", "not_attempted"]);
    expect(read()).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("blocks a delayed owner after cancellation, even after returning a frozen report", async () => {
    const { read, options, requests } = bus(page(first));
    const abort = new AbortController();
    let resume!: () => void, done!: () => void;
    const hold = new Promise<void>(r => { resume = r; });
    const finished = new Promise<void>(r => { done = r; });
    const pass = await consumerWorker({ ...options, alarms: { async protect(work) {
      abort.abort();
      await hold;
      try { return await work(); } finally { done(); }
    } } }).run({ signal: abort.signal });
    expect(pass.stopped).toBe("aborted");
    expect(Object.isFrozen(pass.results[0])).toBe(true);
    const original = JSON.stringify(pass);
    resume();
    await finished;
    expect(read()).toBeUndefined();
    expect(JSON.stringify(pass)).toBe(original);
    expect(requests).toHaveLength(1);
  });

  it("keeps the local result when cancellation interrupts a dispatched acknowledgement", async () => {
    const abort = new AbortController();
    const { options, requests, read } = bus(page(first), async () => {
      abort.abort();
      return ack(first.id);
    });
    const pass = await consumerWorker(options).run({ signal: abort.signal });
    expect(pass.stopped).toBe("aborted");
    expect(pass.results[0]).toMatchObject({ local: "applied", action: "ack", settlement: "unconfirmed" });
    expect(read()).toBe("1");
    expect(requests).toHaveLength(2);
  });

  it("checks the absolute deadline even inside synchronous work", async () => {
    const { options, requests, read } = bus(page(first));
    const clock = vi.spyOn(Date, "now");
    try {
      const pass = await consumerWorker({ ...options, apply(tx, event) {
        apply(tx, event);
        clock.mockReturnValue(Date.now() + 5000);
      } }).run({ timeoutMs: 3500 });
      expect(pass.stopped).toBe("deadline_exceeded");
      expect(pass.results[0]).toMatchObject({ local: "failed", action: "none", settlement: "not_sent" });
      expect(read()).toBeUndefined();
      expect(requests).toHaveLength(1);
    } finally { clock.mockRestore(); }
  });
});
