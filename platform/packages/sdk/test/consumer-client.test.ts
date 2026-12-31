import { describe, expect, it, vi } from "vitest";
import { consumerRegistry, pullConsumer, type ConsumerBinding } from "../src/consumers.js";

const origin = "https://events.test/a";
const token = "only-for-this-test";
const owner = { orgId: "org_example1", appId: "demo" };
const filter = "com.admetos.demo.*";
const binding: ConsumerBinding = {
  consumerVersion: 1, name: "index", id: "con_" + "a".repeat(32),
  ...owner, filter, maxAttempts: 5, leaseSeconds: 60, createdAt: 2000,
};
const position = "/v1/consumers/index/instance", path = position + "/" + binding.id;
const lag = { pending: 2, capped: false, inFlight: 2, delayed: 0, deadLettered: 0, oldestPendingAgeMs: 42 };
const first = "1.0123456789abcdef", last = "2.abcdef0123456789";
const one = {
  id: first, attempt: 1,
  event: {
    specversion: "1.0", id: "test-event-1", time: "2026-12-26T00:00:00Z", type: "com.admetos.demo.note.saved",
    source: "adm://demo", orgid: owner.orgId, actorid: "demo", actortype: "system", data: { title: "Hello" },
  },
};
const two = { id: last, attempt: 2, event: { ...one.event, id: "test-event-2" } };
const batch = { binding, events: [one, two], lag, full: false, contended: false };
const reply = (data: unknown, status = 200) => Response.json(data, { status });

function stub(...answers: (Response | Error)[]) {
  const calls: { path: string; method: string; body: unknown; init: RequestInit }[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const uri = String(url);
    expect(uri.startsWith(origin)).toBe(true);
    calls.push({ path: uri.slice(origin.length), method: init?.method ?? "", body: init?.body && JSON.parse(String(init.body)), init: init ?? {} });
    const answer = answers.shift();
    if (!answer || answer instanceof Error) throw answer ?? new Error("unexpected call");
    return answer;
  };
  const settings = { token, baseUrl: origin, fetch };
  const registry = consumerRegistry({ ...owner, ...settings });
  const client = pullConsumer({ binding, ...settings });
  return { calls, client, registry, settings };
}

describe("pull consumer client", () => {
  it("uses a private request and pins every operation to the returned lifetime", async () => {
    const { calls, registry, client } = stub(
      reply({ binding, lag, created: true }, 201), reply({ consumerVersion: 1, ...owner, bindings: [binding] }),
      reply({ binding, lag }), reply({ binding, lag }), reply(batch),
      reply({ binding, acked: [first], stale: [last] }), reply({ binding, nacked: [last], stale: [] }),
      reply({ binding, extended: [first], stale: [] }), reply({ removed: binding }),
    );
    expect(await registry.ensure("index", { filter, start: "now" })).toEqual({ binding, lag, created: true });
    expect(await registry.list()).toEqual([binding]);
    expect(await registry.inspect("index")).toEqual({ binding, lag });
    expect(await client.status()).toEqual({ binding, lag });
    const pulled = await client.pull({ max: 2, leaseSeconds: 30 });
    expect(pulled.events.map(e => e.id)).toEqual([first, last]);
    expect(Object.isFrozen(pulled.events[0]?.event.data)).toBe(true);
    expect(await client.ack([first, last])).toEqual({ accepted: [first], stale: [last] });
    expect(await client.nack([last], { delaySeconds: 3 })).toEqual({ accepted: [last], stale: [] });
    expect(await client.extend([first])).toEqual({ accepted: [first], stale: [] });
    await client.remove();
    expect(calls.map(({ path, method, body }) => [path, method, body])).toEqual([
      [position, "PUT", { consumerVersion: 1, ...owner, filter, maxAttempts: 5, leaseSeconds: 60, start: "now" }],
      ["/v1/consumers?view=bindings", "GET", undefined], [position, "GET", undefined], [path, "GET", undefined],
      [path + "/pull", "POST", { max: 2, leaseSeconds: 30 }], [path + "/ack", "POST", { ids: [first, last] }],
      [path + "/nack", "POST", { ids: [last], delaySeconds: 3 }], [path + "/extend", "POST", { ids: [first], leaseSeconds: 60 }],
      [path, "DELETE", undefined],
    ]);
    for (const { init, body } of calls) {
      expect(init).toMatchObject({ credentials: "omit", redirect: "manual", cache: "no-store" });
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe("Bearer " + token);
      expect(headers.get("content-type")).toBe(body ? "application/json" : null);
    }
  });

  it("rejects invalid requests before acquiring credentials", async () => {
    const { calls, registry, client } = stub();
    for (const op of [
      registry.inspect("x/y"), registry.ensure("work", { start: "beginning", filter: "other" }),
      client.pull({ max: 101 }), client.pull({ leaseSeconds: 4 }), client.nack([first], { delaySeconds: -1 }),
      client.extend([last], { leaseSeconds: 3601 }), client.ack([]), client.ack([first, first]), client.ack(["0.0123456789abcdef"]),
      client.deadLetters({ after: "dl_1/other" }), client.redeliver("bad/id"),
    ]) await expect(op).rejects.toMatchObject({ code: "invalid_argument", sent: false });
    expect(calls).toHaveLength(0);
  });

  it("does not trust an ID alone for the response or the requested policy", async () => {
    for (const delta of [
      { name: "renamed" }, { appId: "other" }, { orgId: "org_example2" }, { id: "con_" + "b".repeat(32) },
      { filter: "com.admetos.*" }, { maxAttempts: 6 }, { leaseSeconds: 61 }, { createdAt: 2001 }, { consumerVersion: 2 },
    ]) {
      const other = { ...binding, ...delta };
      const { client } = stub(reply({ binding: other, lag }), reply({ ...batch, binding: other }), reply({ removed: other }));
      await expect(client.status()).rejects.toMatchObject({ code: "invalid_response", sent: true });
      await expect(client.pull()).rejects.toMatchObject({ code: "invalid_response", sent: true });
      await expect(client.remove()).rejects.toMatchObject({ code: "invalid_response", sent: true });
    }
    const { registry } = stub(
      reply({ ...owner, consumerVersion: 1, bindings: [binding, binding] }), reply({ ...owner, consumerVersion: 1, bindings: [{ ...binding, appId: "other" }] }),
      reply({ binding: { ...binding, name: "other" }, lag }), reply({ binding, lag, created: false }),
    );
    await expect(registry.list()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(registry.list()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(registry.inspect("index")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(registry.ensure("index", { filter, start: "now", maxAttempts: 3 })).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("copies the operator's binding and snapshots acknowledgements before awaiting a token", async () => {
    const { settings, calls } = stub(reply({ binding, acked: [first], stale: [] }));
    const b = { ...binding }, selected = [first];
    const client = pullConsumer({ ...settings, token: async () => token, binding: b });
    b.name = "other";
    const op = client.ack(selected);
    selected[0] = last;
    expect(await op).toEqual({ accepted: [first], stale: [] });
    expect(calls[0]).toMatchObject({ path: path + "/ack", body: { ids: [first] } });
  });

  it("rejects partial, repeated, mismatched and fabricated settlement evidence", async () => {
    for (const fields of [
      { acked: [first] }, { acked: [first], stale: [] }, { acked: [first, first], stale: [] },
      { acked: [first, last], stale: [last] }, { acked: [first], stale: ["3.1234567890abcdef"] },
      { acked: [first, last], stale: [], unknown: true }, { nacked: [first, last], stale: [] },
    ]) {
      const { client } = stub(reply({ binding, ...fields }));
      await expect(client.ack([first, last])).rejects.toMatchObject({ code: "invalid_response", sent: true });
    }
  });

  it("fails a whole batch before handing out a restricted, oversized or out-of-order event", async () => {
    for (const value of [
      { ...batch, events: [two, one] }, { ...batch, full: true }, { ...batch, contended: true },
      { ...batch, events: [one, { ...two, attempt: 6 }] },
      { ...batch, events: [{ ...one, event: { ...one.event, orgid: "other" } }] },
      { ...batch, events: [{ ...one, event: { ...one.event, data: { s: "x".repeat(65536) } } }] },
      { ...batch, events: [{ ...one, event: { ...one.event, source: "adm://other" } }] },
      { ...batch, events: [{ ...one, event: { ...one.event, type: "com.admetos.other.note.saved", source: "adm://other" } }] },
      { ...batch, events: batch.events.map(row => ({ ...row, event: { ...row.event, subject: "same" } })) },
    ]) await expect(stub(reply(value)).client.pull()).rejects.toMatchObject({ code: "invalid_response", sent: true });
    const broad = { ...binding, filter: "com.admetos.*" };
    const { settings } = stub(reply({ ...batch, binding: broad, events: [
      { ...one, event: { ...one.event, type: "com.admetos.drive.memory.file_added", source: "adm://drive" } },
    ] }));
    await expect(pullConsumer({ ...settings, binding: broad }).pull()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(stub(reply(batch)).client.pull({ max: 1 })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(stub(new Response("x".repeat(600 * 1024))).client.pull({ max: 1 }))
      .rejects.toMatchObject({ code: "payload_too_large", sent: true });
  });

  it("can page and replay a subject prefix without treating a missing ID as batch permission", async () => {
    const row = {
      id: "dl_7", eventId: one.event.id, type: one.event.type, subject: null,
      attempts: 5, failedAt: 5000, redeliveredAt: null, error: "timed out",
    };
    const { client, calls } = stub(
      reply({ binding, failures: [row], next: row.id }), reply({ binding, redelivered: ["dl_9", "dl_7"] }, 202),
      reply({ binding, redelivered: [] }, 202), reply({ binding, failures: [row], next: row.id }),
      reply({ binding, failures: [row], next: "dl_8" }), reply({ binding, redelivered: ["dl_7", "dl_7"] }, 202),
    );
    expect(await client.deadLetters({ limit: 1 })).toEqual({ failures: [row], next: "dl_7" });
    expect(await client.redeliver("dl_7")).toEqual(["dl_9", "dl_7"]);
    expect(await client.redeliverBatch()).toEqual([]);
    await expect(client.deadLetters({ limit: 1, after: "dl_7" })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.deadLetters({ limit: 1 })).rejects.toMatchObject({ code: "invalid_response" });
    await expect(client.redeliver("dl_7")).rejects.toMatchObject({ code: "invalid_response" });
    expect(calls.map(c => c.path).slice(0, 3)).toEqual([
      path + "/dead-letters?limit=1", path + "/dead-letters/dl_7/redeliver", path + "/redeliver",
    ]);
  });

  it("retries reads once and never retries a lost mutation or falls back to a name", async () => {
    const unavailable = () => new Response("private", { status: 503, headers: { "retry-after": "0" } });
    const { registry, client, calls } = stub(
      unavailable(), reply({ binding, lag }), unavailable(), unavailable(), new Error("hidden"), unavailable(), reply({}, 404),
    );
    expect(await client.status()).toEqual({ binding, lag });
    await expect(registry.ensure("index", { filter, start: "now" })).rejects.toMatchObject({ status: 503, sent: true });
    await expect(client.pull()).rejects.toMatchObject({ status: 503, sent: true });
    await expect(client.ack([first])).rejects.toMatchObject({ code: "unavailable", sent: true });
    await expect(client.remove()).rejects.toMatchObject({ status: 503, sent: true });
    await expect(client.status()).rejects.toMatchObject({ code: "not_found" });
    expect(calls.map(c => c.method)).toEqual(["GET", "GET", "PUT", "POST", "POST", "DELETE", "GET"]);
    expect(calls.every(c => c.path.startsWith(position))).toBe(true);
  });

  it("honors cancellation and full-call deadlines without exposing rejected inputs in telemetry", async () => {
    const fetch = vi.fn(async () => reply(batch));
    const metrics: unknown[] = [];
    const client = pullConsumer({
      binding, fetch, token: async () => new Promise<string>(() => {}), onRequest: m => metrics.push(m),
    });
    await expect(client.pull({ signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted", sent: false });
    await expect(client.pull({ timeoutMs: 20 })).rejects.toMatchObject({ code: "deadline_exceeded", sent: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(metrics).toHaveLength(1);
    expect(JSON.stringify(metrics)).not.toContain(binding.id);
  });
});
