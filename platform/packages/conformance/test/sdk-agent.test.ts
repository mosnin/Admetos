import { describe, it, expect, expectTypeOf, vi } from "vitest";
import {
  IDEMPOTENCY_META, MANDATE_META, MCP_AUDIENCE, PENDING_APPROVAL_META, RecordReceipt, UNTRUSTED_INPUT_META,
  UNTRUSTED_OUTPUT_META, argumentsHash,
} from "@admetos/contracts";
import { openAgentTurn, openModelTurn, type ModelOffer, type ModelView, type AgentReview, type AgentTool, type AgentTurnOptions } from "@admetos/sdk/agent";
import { defineApp, z } from "@admetos/sdk/app";
import { memoryStore } from "@admetos/sdk/storage";
import { mockIssuer, TEST_AGENT, TEST_ORG } from "../src/issuer.js";
import { app, manifest, urn } from "./sdk-fixture.js";

const demo = defineApp({
  manifest,
  tools: {
    ...app.tools,
    credential: { ...app.tools.read, policy: { ...app.tools.read.policy, credential: true } },
    external: { ...app.tools.write, policy: { effect: "external" }, output: RecordReceipt },
    irreversible: { ...app.tools.change, policy: { ...app.tools.change.policy, irreversible: true }, output: RecordReceipt },
    change: { ...app.tools.change, output: RecordReceipt },
  },
});
const input = { urn, requestId: "intent-1", version: 0, title: "Private work" };
const fixed = { expectedVersion: 0, idempotencyKey: input.requestId };
const old = { app: "demo", tool: "memory", since: "2026-02-02T00:00:00.000Z" };
const latest = { app: "demo", tool: "read", since: "2026-03-02T00:00:00.000Z" };
const audience = MCP_AUDIENCE;
const mandate = "mnd_" + "a".repeat(26);
const approval = "apr_" + "b".repeat(26);

type Options = AgentTurnOptions<AgentTool<typeof demo.tools>>;
interface Message {
  id: number; method: string;
  params: { name: string; arguments: Record<string, unknown>; _meta?: Record<string, unknown> };
}

async function fixture(descriptor?: (entry: Record<string, unknown>) => Record<string, unknown>) {
  const issuer = await mockIssuer();
  const store = memoryStore();
  const credentials = await issuer.agentToken({ audience });
  const sent: Message[] = [];
  const reviews: AgentReview[] = [];
  const settings: Options = {
    slug: TEST_ORG.slug, orgId: TEST_ORG.id, agentId: TEST_AGENT.id, jwks: issuer.jwks,
    token: () => credentials, store, allow: ["read", "change"], mandate,
    durationMs: 30_000, maxCalls: 4, untrusted: old,
    permit: (request) => { reviews.push(request); return request.action.target === urn; },
    async fetch(_url, init) {
      const message = JSON.parse(String(init?.body)) as Message;
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
      if (message.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
      if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
      sent.push(message);
      const content = [{ type: "text", text: "data" }];
      if (message.params.name === "admetos_describe") {
        const { name } = message.params.arguments;
        const entry = demo.catalog.find((item) => name === "demo_" + item.name);
        if (!entry) throw new Error("Unexpected application tool");
        const description = { ...entry, name, app: "demo" };
        return reply({ content, structuredContent: description, ...descriptor?.(description) });
      }
      if (message.params.name === "demo_read") return reply({
        content, _meta: { [UNTRUSTED_OUTPUT_META]: latest }, structuredContent: { title: "First draft" },
      });
      return reply({
        content, _meta: { [UNTRUSTED_OUTPUT_META]: old }, structuredContent: {
          receiptVersion: 1, id: "rec_00001", ...reviews.at(-1)?.expected, committedAt: new Date().toISOString(),
        },
      });
    },
  };
  const turn = (extra: Partial<Options> = {}) => openAgentTurn(demo, { ...settings, ...extra });
  return { turn, settings, store, issuer, sent, reviews, credentials };
}

describe("bounded agent host", () => {
  it("keeps a separate bounded setup budget, verifies every token and exposes only local descriptors", async () => {
    const { turn, sent, reviews, credentials } = await fixture();
    const token = vi.fn(() => credentials);
    const current = await turn({ token, catalogCheck: "individual", maxCalls: 1 });
    expect(token).toHaveBeenCalledTimes(4); // negotiation, initialized, two descriptors
    expect(sent.map((m) => m.params)).toEqual(["demo_change", "demo_read"].map((name) => ({
      name: "admetos_describe", arguments: { name },
    })));
    expect(reviews).toEqual([]);
    expect(current.status()).toMatchObject({ phase: "open", remaining: 1, untrusted: old });
    expect(current.catalog[0]).toBe(demo.catalog.find((item) => item.name === "change"));
    expect(await current.read("read", { urn })).toMatchObject({ kind: "result" });
    expect(token).toHaveBeenCalledTimes(5);
    expect(current.status()).toMatchObject({ phase: "closed", remaining: 0 });
    expect(reviews).toHaveLength(1);
  });

  it("never weakens a requested page check for an older gateway", async () => {
    const { turn, sent, reviews, credentials } = await fixture();
    const token = vi.fn(() => credentials);
    await expect(turn({ token, catalogCheck: "page" })).rejects.toMatchObject({ code: "unavailable", sent: false });
    expect(token).toHaveBeenCalledTimes(2);
    expect(sent).toEqual([]);
    expect(reviews).toEqual([]);
  });

  it("stops before any proposal or attempt when comparison fails or a token changes", async () => {
    for (const label of [false, true]) {
      const { turn, reviews, store, sent } = await fixture((entry) => label
        ? { _meta: { [UNTRUSTED_OUTPUT_META]: latest } }
        : { structuredContent: { ...entry, outputSchema: { changed: true } } });
      const before = store.snapshotForTests();
      await expect(turn({ catalogCheck: "individual" })).rejects.toMatchObject({ code: label ? "invalid_response" : "conflict" });
      expect(sent.map((m) => m.params.name)).toEqual(["admetos_describe"]);
      expect(reviews).toEqual([]);
      expect(store.snapshotForTests()).toEqual(before);
    }
    const { turn, sent, credentials, reviews } = await fixture();
    let count = 0;
    await expect(turn({ catalogCheck: "individual", token: () => ++count === 4 ? "" : credentials }))
      .rejects.toMatchObject({ code: "unauthenticated" });
    expect(sent).toHaveLength(1);
    expect(reviews).toEqual([]);
    for (const bad of [null, "false", 0]) {
      // @ts-expect-error JavaScript callers can bypass the option type.
      await expect(turn({ catalogCheck: bad })).rejects.toMatchObject({ code: "invalid_argument" });
    }
    await expect(turn({ catalogCheck: "individual", allow: new Array(26).fill("read") })).rejects.toMatchObject({ code: "invalid_argument" });
  });

  it("limits the surface statically and dynamically before acquiring a token", async () => {
    expectTypeOf<AgentTool<typeof demo.tools>>().toEqualTypeOf<"read" | "change">();
    const { settings, turn } = await fixture();
    let tokens = 0;
    for (const tool of ["private", "write", "credential", "external", "irreversible", "remove", "admetos_approval"]) {
      await expect(turn({ allow: [tool as "change"], token: () => { tokens++; return ""; } })).rejects.toThrow();
    }
    for (const params of [{ maxCalls: 0 }, { maxCalls: 101 }, { durationMs: 0 }, { durationMs: 120001 }]) {
      await expect(turn(params)).rejects.toMatchObject({ code: "invalid_argument" });
    }
    expect(tokens).toBe(0);
    const reader = await openAgentTurn(demo, { ...settings, allow: ["read"] });
    expect(reader.catalog.map((t) => t.name)).toEqual(["read"]);
    expect(Object.keys(reader).sort()).toEqual(["catalog", "close", "read", "status", "submit"]);
    // @ts-expect-error this turn has no submit capability, even though the declaration does
    await expect(reader.submit("change", input, fixed)).rejects.toMatchObject({ code: "forbidden" });
    expect(reader.status().phase).toBe("closed");
  });

  it("carries labels, pins a mandate, freezes the reviewed input and submits a scoped request only once", async () => {
    const { turn, reviews, sent, store, credentials } = await fixture();
    const current = await turn();
    const read = await current.read("read", { urn });
    expect(read).toMatchObject({ kind: "result", untrusted: latest, value: { title: "First draft" } });
    if (read.kind === "result") expectTypeOf(read.value.title).toBeString();
    expect(current.status()).toEqual({ phase: "open", untrusted: latest, remaining: 3 });
    const command = { ...input }, scope = { ...fixed };
    const saving = current.submit("change", command, scope);
    command.title = "different";
    scope.idempotencyKey = "different";
    expect(await saving).toMatchObject({ kind: "attempted", outcome: { kind: "result" }, attempt: { untrusted: latest } });
    expect(current.status()).toEqual({ phase: "closed", untrusted: latest, remaining: 0 });
    await expect(current.submit("change", input, fixed)).rejects.toMatchObject({ sent: false });
    expect(reviews[1]).toMatchObject({
      agentId: TEST_AGENT.id, orgId: TEST_ORG.id, mandate, input, operation: fixed.idempotencyKey,
      expected: { principal: { kind: "agent", id: TEST_AGENT.id }, version: 1, argumentsHash: await argumentsHash(input) },
      untrusted: latest,
    });
    expect(Object.isFrozen(reviews[1]!.input)).toBe(true);
    expect(sent[0]!.params._meta).toEqual({ [UNTRUSTED_INPUT_META]: old, [MANDATE_META]: mandate });
    expect(sent[1]!.params).toEqual({ name: "demo_change", arguments: input, _meta: {
      [UNTRUSTED_INPUT_META]: latest, [IDEMPOTENCY_META]: fixed.idempotencyKey, [MANDATE_META]: mandate,
    } });
    expect(await (await turn()).submit("change", input, fixed)).toMatchObject({ kind: "observe", attempt: { untrusted: latest } });
    expect(await (await turn()).submit("change", command, fixed)).toEqual({ kind: "conflict" });
    expect(sent).toHaveLength(2);
    const trace = JSON.stringify([current, reviews, store.snapshotForTests()]);
    expect(trace).not.toContain(credentials);
    expect(JSON.stringify(store.snapshotForTests())).not.toContain(input.title);
  });

  it("rejects credential changes during renewal before they reach the gateway", async () => {
    const { turn, issuer, credentials, sent } = await fixture();
    for (const other of [
      await issuer.accessToken({ audience }),
      await issuer.agentToken({ audience, agent: { id: "agt_test0002", name: "Other" } }),
      await issuer.agentToken({ audience, org: "org_test0002" }),
      await issuer.agentToken({ audience: "urn:admetos:app:demo" }),
      await issuer.agentToken({ audience, expiresIn: "-1s" }),
      await issuer.agentToken({ audience, expiresIn: "1h" }),
    ]) {
      let reads = 0;
      const active = await turn({ token: () => ++reads <= 2 ? credentials : other });
      await expect(active.read("read", { urn })).rejects.toMatchObject({ code: "unauthenticated", sent: false });
      expect(active.status().phase).toBe("closed");
    }
    await expect(turn({ slug: "wrong" })).rejects.toMatchObject({ code: "unauthenticated", sent: false });
    expect(sent).toEqual([]);
  });

  it("stops on local denial, cancellation, expiration, budget exhaustion or input mismatch", async () => {
    const { turn, sent } = await fixture();
    const denied = await turn();
    await expect(denied.submit("change", { ...input, urn: urn + "x" }, fixed)).rejects.toMatchObject({ code: "forbidden" });
    await expect((await turn()).submit("change", input, { ...fixed, idempotencyKey: "other" })).rejects.toThrow();
    const controller = new AbortController();
    const interrupted = await turn({ signal: controller.signal, permit: () => { controller.abort(); return true; } });
    await expect(interrupted.submit("change", input, fixed)).rejects.toMatchObject({ code: "aborted" });
    const expired = await turn();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 40_000);
      await expect(expired.read("read", { urn })).rejects.toMatchObject({ code: "deadline_exceeded" });
    } finally { vi.useRealTimers(); }
    expect(sent).toHaveLength(0);
    const one = await turn({ maxCalls: 1 });
    await one.read("read", { urn });
    await expect(one.read("read", { urn })).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  it("cannot start a submission while a pending read can still change its input label", async () => {
    const { turn, sent } = await fixture();
    const current = await turn({ untrusted: undefined });
    const reading = current.read("read", { urn });
    expect(current.status().phase).toBe("busy");
    await expect(current.submit("change", input, fixed)).rejects.toMatchObject({ code: "conflict" });
    await reading;
    expect(current.status().untrusted).toEqual(latest);
    expect(sent).toHaveLength(1);
  });

  it("keeps a local label on unmarked reads through an older service", async () => {
    const { turn, settings } = await fixture();
    const current = await turn({ untrusted: undefined, fetch: async (url, init) => {
      const res = await settings.fetch!(url, init);
      if (res.status !== 200) return res;
      const rpc = await res.json() as { result: Record<string, unknown> };
      delete rpc.result._meta;
      return Response.json(rpc);
    } });
    expect(await current.read("read", { urn })).toMatchObject({ kind: "result", untrusted: { app: "demo", tool: "read" } });
    expect(current.status().untrusted?.tool).toBe("read");
  });

  for (const mode of ["pending_approval", "refused", "indeterminate"]) {
    it("closes after " + mode + " with no continuation or repeat dispatch", async () => {
      const { turn, settings } = await fixture();
      let calls = 0;
      const fetch: typeof globalThis.fetch = async (url, init) => {
        const msg = JSON.parse(String(init?.body)) as Message;
        if (msg.method !== "tools/call") return settings.fetch!(url, init);
        calls++;
        if (mode === "refused") return new Response(null, { status: 403 });
        if (mode === "indeterminate") throw new Error("lost");
        const digest = await argumentsHash(input);
        const expiresAt = "2030-01-01T00:00:00.000Z";
        const reason = "floor.irreversible_two_agents";
        return Response.json({
          jsonrpc: "2.0", id: msg.id, result: { isError: true, content: [], _meta: { [PENDING_APPROVAL_META]: true },
            structuredContent: {
              tool: "demo_change", argumentsHash: digest, traceId: "1".repeat(32), status: "pending_approval",
              obligations: [{ type: "approval", reason, count: 2, approvers: ["agent", "person"], distinctRoles: true,
                excludeRequester: true, argumentsHash: digest }], reasons: [{ code: reason }],
              receipt: { id: "r", at: expiresAt }, approval: { id: approval, expiresAt, url: "https://example.org/" },
            },
          },
        });
      };
      const current = await turn({ fetch });
      expect(await current.submit("change", input, fixed)).toMatchObject({ kind: "attempted", outcome: { kind: mode } });
      expect(current.status().phase).toBe("closed");
      await expect(current.submit("change", input, fixed)).rejects.toThrow();
      expect(await (await turn()).submit("change", input, fixed)).toMatchObject({ kind: "observe" });
      expect(calls).toBe(1);

      const model = await openModelTurn(demo, { ...settings, store: memoryStore(), tools: views, fetch });
      const offer = model.offer(["change"]);
      const write = await offer.respond([proposal(offer, { title: input.title })]);
      expect(write).toMatchObject({ kind: "write", submission: { kind: "attempted", outcome: { kind: mode } } });
      expect(write).not.toHaveProperty("message");
      await expect(offer.respond([])).rejects.toThrow();
      expect(calls).toBe(2);
    });
  }
});

const views = {
  read: { name: "read_title", description: "Look up the title.", fixed: { urn }, accept: [], expose: ["title"] },
  change: {
    name: "edit_title", description: "Propose a new title.", fixed: { urn, requestId: input.requestId, version: 0 },
    accept: ["title"], intent: fixed,
  },
} as const;
const projection = async () => {
  const base = await fixture();
  const { allow: _, ...host } = base.settings;
  const open = (override: Partial<typeof host> = {}) => openModelTurn(demo, { ...host, ...override, tools: views });
  return { ...base, host, open };
};
function reference(offer: ModelOffer) {
  const schema = offer.tools[0]!.inputSchema;
  const { step } = schema.properties as { step: { enum: [string] } };
  return step.enum[0];
}
function proposal(offer: ModelOffer, args: Record<string, unknown> = {}, id = "call_1") {
  return { id, name: offer.tools[0]!.name, arguments: { step: reference(offer), ...args } };
}

describe("one model decision at a time", () => {
  it("projects only reviewed fields and keeps the exact resolved call, mandate and source with the host", async () => {
    const { open, reviews, sent, store } = await projection();
    const turn = await open();
    expect(turn.status()).toMatchObject({ phase: "ready", remaining: 4, untrusted: old });
    const first = turn.offer(["read"]);
    expect(turn.status().phase).toBe("waiting");
    expect(first.tools).toHaveLength(1);
    expect(first.tools[0]).toMatchObject({ name: "read_title", readOnly: true,
      inputSchema: { type: "object", additionalProperties: false, required: ["step"] } });
    expect(Object.isFrozen(first.tools[0]!.inputSchema.properties)).toBe(true);
    const result = await first.respond([proposal(first)]);
    expect(result).toEqual({ kind: "read", message: {
      role: "tool", toolCallId: "call_1", content: JSON.stringify({ untrusted: true, data: { title: "First draft" } }),
    } });
    expect(turn.status()).toMatchObject({ phase: "ready", remaining: 3, untrusted: latest });
    const second = turn.offer(["change"]);
    expect(reference(first)).not.toBe(reference(second));
    expect(second.tools[0]).toMatchObject({ name: "edit_title", readOnly: false,
      inputSchema: { additionalProperties: false, required: ["step", "title"] } });
    const visible = JSON.stringify([first.tools, result, second.tools]);
    for (const secret of [TEST_ORG.id, TEST_AGENT.id, urn, mandate, input.requestId, "version", "requestId",
      latest.since, old.since, "demo_read", "demo_change", "authorization", "receiptVersion"]) {
      expect(visible).not.toContain(secret);
    }
    const write = await second.respond([proposal(second, { title: input.title }, "call_2")]);
    expect(write).toMatchObject({ kind: "write", submission: { kind: "attempted", outcome: { kind: "result" } } });
    expect(write).not.toHaveProperty("message");
    expect(reviews[1]).toMatchObject({ input, mandate, untrusted: latest, operation: input.requestId });
    expect(sent[1]!.params).toMatchObject({ name: "demo_change", arguments: input,
      _meta: { [UNTRUSTED_INPUT_META]: latest, [MANDATE_META]: mandate, [IDEMPOTENCY_META]: input.requestId } });
    expect(JSON.stringify(store.snapshotForTests())).not.toContain(input.title);
    expect(turn.signal.aborted).toBe(true);
    const next = await open();
    const again = next.offer(["change"]);
    expect(await again.respond([proposal(again, { title: input.title })])).toMatchObject({
      kind: "write", submission: { kind: "observe" },
    });
    expect(sent).toHaveLength(2);
    expect(next.status().phase).toBe("closed");
  });

  it("does not dispatch a malformed, overbroad, duplicated or stale provider reply", async () => {
    const { open, reviews, sent } = await projection();
    const previous = await open();
    const earlier = previous.offer(["read"]);
    previous.close();
    const malformed: ((p: ReturnType<typeof proposal>) => unknown)[] = [
      (p) => p, () => null, () => [null], () => [proposal(earlier)], (p) => [p, p],
      (p) => [{ ...p, id: "" }], (p) => [{ ...p, id: "line\nbreak" }], (p) => [{ ...p, extra: true }],
      (p) => [{ ...p, name: "edit_title" }], (p) => [{ ...p, name: "read" }],
      (p) => [{ ...p, arguments: {} }], (p) => [{ ...p, arguments: JSON.stringify(p.arguments) }],
      (p) => [{ ...p, arguments: { ...p.arguments, urn } }],
      (p) => [{ ...p, arguments: { ...p.arguments, ["__proto__"]: "unexpected" } }],
      (p) => [{ ...p, arguments: { ...p.arguments, step: "wrong" } }],
    ];
    for (const make of malformed) {
      const turn = await open();
      const current = turn.offer(["read"]);
      await expect(current.respond(make(proposal(current)))).rejects.toMatchObject({ code: "invalid_argument", sent: false });
      expect(turn.signal.aborted).toBe(true);
    }
    for (const extra of [{ urn }, { requestId: "changed" }, { version: 1 }, { _meta: { mandate } }, { title: 1 }]) {
      const current = (await open()).offer(["change"]);
      await expect(current.respond([proposal(current, { title: "Title", ...extra })])).rejects.toMatchObject({ code: "invalid_argument" });
    }
    const large = (await open()).offer(["change"]);
    await expect(large.respond([proposal(large, { title: "λ".repeat(32_768) })])).rejects.toMatchObject({ code: "payload_too_large" });
    expect(sent).toEqual([]);
    expect(reviews).toEqual([]);
  });

  it("consumes a proposal before dispatch and never invalidates a later offer by replaying an old one", async () => {
    const { open, sent } = await projection();
    const turn = await open();
    expect(() => turn.offer([])).toThrow();
    expect(() => turn.offer(["read", "read"])).toThrow();
    expect(() => turn.offer(["external" as "read"])).toThrow();
    const first = turn.offer(["read"]);
    expect(() => turn.offer(["change"])).toThrow(/conflict/);
    const reply = [proposal(first)];
    const pending = first.respond(reply);
    expect(turn.status().phase).toBe("busy");
    await expect(first.respond(reply)).rejects.toMatchObject({ code: "conflict" });
    expect(() => turn.offer(["change"])).toThrow(/conflict/);
    expect(await pending).toMatchObject({ kind: "read" });
    const second = turn.offer(["read", "change"]);
    expect(second.tools.map((entry) => entry.name)).toEqual(["read_title", "edit_title"]);
    await expect(first.respond(reply)).rejects.toMatchObject({ code: "conflict" });
    expect(turn.status().phase).toBe("waiting");
    await expect(second.respond([proposal(second)])).rejects.toMatchObject({ code: "invalid_argument" });
    expect(turn.status().phase).toBe("closed");
    expect(sent).toHaveLength(1);
  });

  it("lets a model stop, and aborts a pending step on cancellation or deadline", async () => {
    const { open, sent } = await projection();
    const ended = await open();
    expect(await ended.offer(["read"]).respond([])).toEqual({ kind: "stopped" });
    expect(ended.signal.aborted).toBe(true);
    const stop = new AbortController();
    const cancelled = await open({ signal: stop.signal });
    const one = cancelled.offer(["read"]);
    stop.abort();
    expect(cancelled.signal.aborted).toBe(true);
    await expect(one.respond([proposal(one)])).rejects.toMatchObject({ code: "aborted" });
    const expiring = await open({ durationMs: 30_000 });
    const two = expiring.offer(["read"]);
    const original = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(original + 30_001);
    try {
      await expect(two.respond([proposal(two)])).rejects.toMatchObject({ code: "aborted" });
      expect(expiring.status().phase).toBe("closed");
    } finally {
      expiring.close();
      clock.mockRestore();
    }
    expect(sent).toEqual([]);
  });
});

describe("host control of model tools", () => {
  it("checks declarations before contacting the gateway and rejects every policy field and invalid projection", async () => {
    const { host } = await projection();
    const fetch = vi.fn(host.fetch!);
    expectTypeOf<ModelView<typeof demo.tools.read>["accept"][number]>().toEqualTypeOf<never>();
    expectTypeOf<ModelView<typeof demo.tools.change>["accept"][number]>().toEqualTypeOf<"title">();
    expectTypeOf<ModelView<typeof demo.tools.read>["expose"][number]>().toEqualTypeOf<"title">();
    const { read, change } = views;
    for (const bad of [
      {}, { read: {} }, { absent: read }, { read: { ...read, fixed: {} } },
      { read: { ...read, accept: ["urn"], fixed: {} } }, { read: { ...read, expose: [] } },
      { read: { ...read, name: "not a tool" } }, { read: { ...read, expose: ["extra"] } },
      { read: { ...read, expose: ["title", "title"] } }, { read: { ...read, intent: fixed } },
      { read, change: { ...change, name: read.name } },
      { change: { ...change, accept: ["title", "requestId"] } },
      { change: { ...change, accept: ["title", "version"] } },
      { change: { ...change, accept: ["title", "urn"] } },
      { change: { ...change, accept: ["title", "step"] } },
      { change: { ...change, accept: [], fixed: { ...input, title: 42 } } },
      { change: { ...change, expose: ["id"] } },
      { change: { ...change, intent: { ...fixed, idempotencyKey: "another" } } },
      { change: { ...change, intent: { ...fixed, expectedVersion: 1 } } },
      { credential: read }, { irreversible: change }, { private: read },
    ]) {
      await expect(openModelTurn(demo, { ...host, fetch, tools: bad as unknown as typeof views })).rejects.toThrow();
    }
    const action = defineApp({ manifest, tools: { count: { ...demo.tools.change,
      input: demo.tools.change.input.extend({ total: z.number().int().positive() }),
      policy: { effect: "write", target: { argument: "urn" }, cardinality: { records: { argument: "total" } } },
    } } });
    await expect(openModelTurn(action, { ...host, fetch, tools: {
      count: { ...change, accept: ["title", "total"] },
    } })).rejects.toMatchObject({ code: "invalid_argument" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("snapshots the private host selection, the visible schema and the proposed input", async () => {
    const { host, reviews } = await projection();
    const change = { ...views.change, fixed: { ...views.change.fixed, version: 0 }, intent: { ...fixed }, name: "review" };
    const pending = openModelTurn(demo, { ...host, tools: { change } });
    change.fixed.version = 6;
    change.intent.idempotencyKey = "another";
    change.name = "other";
    const turn = await pending;
    const offer = turn.offer(["change"]);
    expect(offer.tools[0]!.name).toBe("review");
    const args = { ...proposal(offer).arguments, title: "Allowed title" };
    const submission = offer.respond([{ id: "c", name: "review", arguments: args }]);
    args.title = "Changed";
    expect(await submission).toMatchObject({ kind: "write", submission: { kind: "attempted" } });
    expect(reviews).toMatchObject([{ input: { ...input, title: "Allowed title" }, operation: input.requestId }]);
  });

  it("keeps application errors and large data out of the transcript and stops after a local denial", async () => {
    const { open, sent } = await projection();
    for (const [result, expected] of [
      [{ content: [{ type: "text", text: "private failure" }], isError: true }, "blocked"],
      [{ structuredContent: { title: "t".repeat(65_536) }, content: [] }, "too_big"],
    ] as const) {
      const turn = await open({ fetch: async (_url, init) => {
        const msg = JSON.parse(String(init?.body)) as Message;
        const payload = msg.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } } : result;
        return msg.method === "notifications/initialized" ? new Response(null, { status: 202 }) :
          Response.json({ jsonrpc: "2.0", id: msg.id, result: payload });
      } });
      const offer = turn.offer(["read"]);
      const work = offer.respond([proposal(offer)]);
      if (expected === "blocked") {
        const result = await work;
        expect(result).toMatchObject({ kind: "blocked", outcome: { kind: "tool_error" } });
        expect(result).not.toHaveProperty("message");
      } else await expect(work).rejects.toMatchObject({ code: "payload_too_large", sent: true });
      expect(turn.status().phase).toBe("closed");
    }
    const forbidden = await open({ permit: () => false });
    const write = forbidden.offer(["change"]);
    await expect(write.respond([proposal(write, { title: input.title })])).rejects.toMatchObject({ code: "forbidden" });
    expect(forbidden.signal.aborted).toBe(true);
    expect(sent).toEqual([]);
  });
});
