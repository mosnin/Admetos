import { describe, it, expect, expectTypeOf, vi } from "vitest";
import {
  ADMETOS_ISSUER, IDEMPOTENCY_META, MANDATE_META, MCP_AUDIENCE, PENDING_APPROVAL_META, RecordReceipt, UNTRUSTED_INPUT_META,
  UNTRUSTED_OUTPUT_META, OperationKey, argumentsHash, recordHoldBinding,
} from "@admetos/contracts";
import { openAgentTurn, openModelTurn, resumeAgentChange, type ModelOffer, type ModelView, type ModelBriefOptions, type AgentReview, type AgentTool, type AgentTurnOptions } from "@admetos/sdk/agent";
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
    receipt: { ...app.tools.read, input: app.tools.read.input.extend({ requestId: OperationKey }),
      output: z.strictObject({ receipt: RecordReceipt.nullable() }) },
  },
});
const production = defineApp({
  manifest,
  tools: {
    ...demo.tools,
    change: { ...demo.tools.change, policy: { ...demo.tools.change.policy, environment: "production" } },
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
  const credentials = await issuer.agentToken({ audience, scope: "context:read context:write" });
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

  it("stops a fixed production change before negotiation, and a resolved one before a write or review", async () => {
    const { settings, sent, reviews } = await fixture();
    const token = vi.fn(settings.token);
    await expect(openAgentTurn(production, { ...settings, allow: ["change"], token }))
      .rejects.toMatchObject({ code: "forbidden" });
    expect(token).not.toHaveBeenCalled();
    const selected = defineApp({
      manifest,
      tools: {
        change: { ...demo.tools.change, policy: { ...demo.tools.change.policy, environment: { argument: "title" } } },
      },
    });
    const start = () => openAgentTurn(selected, { ...settings, allow: ["change"] });
    for (const title of ["production", "unknown"]) {
      const turn = await start();
      await expect(turn.submit("change", { ...input, title }, fixed)).rejects.toMatchObject({ code: "forbidden" });
      expect(turn.status().phase).toBe("closed");
    }
    expect(reviews).toHaveLength(0);
    expect(sent.filter(m => m.params.name === "demo_change")).toHaveLength(0);
    // The refused attempts left the claim free for a permitted deployment.
    await expect((await start()).submit("change", { ...input, title: "staging" }, fixed))
      .resolves.toMatchObject({ kind: "attempted" });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]!.action.environment).toBe("staging");
  });

  it("limits the surface statically and dynamically before acquiring a token", async () => {
    expectTypeOf<AgentTool<typeof demo.tools>>().toEqualTypeOf<"read" | "change" | "receipt">();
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

  it("requires the current tool scopes on every credential before dispatch, including after renewal", async () => {
    const { issuer, turn, sent, credentials } = await fixture();
    const read = await issuer.agentToken({ audience, scope: "context:read" });
    const write = await issuer.agentToken({ audience, scope: "context:write" });
    let token = credentials;
    const current = await turn({ token: () => token });
    token = read;
    await expect(current.read("read", { urn })).resolves.toMatchObject({ kind: "result" });
    await expect(current.submit("change", input, fixed)).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(current.status().phase).toBe("closed");
    const second = await turn({ token: () => write });
    await expect(second.read("read", { urn })).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(sent.map(m => m.params.name)).toEqual(["demo_read"]);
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

describe("a host-bound read", () => {
  const key = "eff_" + "4".repeat(32);

  it("checks the typed output against the frozen request and preserves the operation selected before dispatch", async () => {
    const { turn, reviews, sent } = await fixture();
    const current = await turn();
    const observed: unknown[] = [];
    const binding = {
      idempotencyKey: key,
      accept(request: AgentReview, value: Readonly<{ title: string }>) {
        observed.push([request, value, Object.isFrozen(value), Object.isFrozen(request.input)]);
        return request.action.target === urn && value.title === "First draft";
      },
    };
    const action = current.read("read", { urn }, binding);
    binding.idempotencyKey = "different";
    binding.accept = () => false;
    await expect(action).resolves.toMatchObject({ kind: "result", untrusted: latest });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ operation: key, input: { urn }, untrusted: old });
    expect(observed).toEqual([[reviews[0], { title: "First draft" }, true, true]]);
    expect(sent[0]?.params._meta).toMatchObject({ [IDEMPOTENCY_META]: key, [UNTRUSTED_INPUT_META]: old });
    expect(await current.read("read", { urn }, {
      idempotencyKey: "another-key",
      accept(_request, value) {
        expectTypeOf(value.title).toBeString();
        return true;
      },
    })).toHaveProperty("kind", "result");
  });

  it("uses the host key through a model step and keeps it out of the tool and projected reply", async () => {
    const { open, sent, reviews } = await projection();
    const turn = await open({ maxCalls: 1 });
    const offer = turn.offer(["read"]);
    const response = await offer.respond([proposal(offer)], {
      idempotencyKey: key,
      accept(request, value) { return request.input.urn === urn && value.title === "First draft"; },
    });
    expect(response).toMatchObject({ kind: "read" });
    expect(reviews[0]?.operation).toEqual(key);
    expect(sent[0]?.params._meta?.[IDEMPOTENCY_META]).toEqual(key);
    expect(JSON.stringify([response, offer])).not.toContain(key);
    expect(turn.status()).toMatchObject({ phase: "closed", untrusted: latest });
  });

  it.each(["mismatch", "throw", "thenable", "cancel"])("withholds the reply and closes after %s", async (reason) => {
    const { open, sent } = await projection();
    const turn = await open();
    const offer = turn.offer(["read"]);
    const pending = offer.respond([proposal(offer)], {
      idempotencyKey: key,
      accept(_request, value) {
        if (reason === "throw") throw Error(String(value.title));
        if (reason === "thenable") return Promise.resolve(true) as unknown as boolean;
        if (reason === "cancel") { turn.close(); return true; }
        return false;
      },
    });
    await expect(pending).rejects.toMatchObject({ code: reason === "cancel" ? "aborted" : "invalid_response", sent: true });
    await expect(pending).rejects.not.toThrow("First draft");
    expect(turn.status()).toMatchObject({ phase: "closed", untrusted: latest });
    await expect(offer.respond([proposal(offer)])).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  it("never sends if the binding is incomplete, names a bad key or accompanies a write", async () => {
    const { open, reviews, sent } = await projection();
    for (const invalid of [null, { idempotencyKey: key }, { idempotencyKey: " ", accept: () => true }]) {
      const offer = (await open()).offer(["read"]);
      await expect(offer.respond([proposal(offer)], invalid as never)).rejects.toMatchObject({ sent: false });
    }
    const edit = (await open()).offer(["change"]);
    await expect(edit.respond([proposal(edit, { title: "new" })], { idempotencyKey: key, accept: () => true }))
      .rejects.toMatchObject({ sent: false });
    expect(reviews).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("does not offer a refused answer to the host comparator", async () => {
    const { open, host } = await projection();
    const turn = await open({ async fetch(url, options) {
      const body = JSON.parse(String(options?.body)) as Message;
      return body.method === "tools/call" ? new Response(null, { status: 403 }) : host.fetch!(url, options);
    } });
    const offer = turn.offer(["read"]);
    const accept = vi.fn(() => true);
    await expect(offer.respond([proposal(offer)], { idempotencyKey: key, accept })).resolves
      .toMatchObject({ kind: "blocked", outcome: { kind: "refused" } });
    expect(accept).not.toHaveBeenCalled();
  });
});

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

const record = "urn:admetos:operate:task:123";
const person = "urn:admetos:directory:contact:4";
const alias = "urn:admetos:govern:work:5";
const link = (name: string) => ADMETOS_ISSUER + "/l/" + name;
const brief = { urn: record, expose: ["kind", "title", "neighbours"] } as const;
const graph = {
  urn: record, id: record, url: link(record), alsoKnownAs: [],
  card: { is: "work", title: "Update ☀️", state: "open", assignee: { urn: person, title: "Not shared" } },
  neighbours: [{ urn: person, url: link(person), card: { is: "person", title: "Ada", email: "ada@example.org" }, depth: 1 }],
  links: [[record, "about", person]],
  recent: [{ type: "com.admetos.operate.task.changed", time: old.since, actor: "user" }],
  openClaims: [{ urn: "urn:admetos:govern:claim:7", title: "Before launch", due: latest.since }],
};
async function withBrief() {
  const base = await projection();
  const { issuer, sent, host } = base;
  const credentials = await issuer.agentToken({ audience, scope: "context:read context:write events:read" });
  const label = { app: "admetos", tool: "admetos_brief", since: new Date().toISOString() };
  const result = { content: [{ type: "text", text: "Do not forward" }], structuredContent: graph,
    _meta: { [UNTRUSTED_OUTPUT_META]: label } };
  const fetcher = (reply: unknown): NonNullable<Options["fetch"]> => async (url, init) => {
    const message = JSON.parse(String(init?.body)) as Message;
    if (message.params?.name !== "admetos_brief") return host.fetch!(url, init);
    sent.push(message);
    return Response.json({ jsonrpc: "2.0", id: message.id, result: reply });
  };
  const settings = { ...host, token: () => credentials, fetch: fetcher(result), tools: views, brief };
  const start = (profile: ModelBriefOptions = brief, overrides: Partial<Options> = {}) =>
    openModelTurn(demo, { ...settings, ...overrides, brief: profile });
  return { ...base, settings, token: credentials, result, label, fetcher, start };
}

describe("a host-selected Graph brief for one model turn", () => {
  it("keeps the Graph source on every review, outside the provider projection and the submitted target", async () => {
    const { start, sent, reviews, label, store } = await withBrief();
    const turn = await start(brief, { catalogCheck: "individual", maxCalls: 3 });
    expect(sent.map(m => m.params.name)).toEqual(["admetos_describe", "admetos_describe", "admetos_brief"]);
    expect(sent.at(-1)?.params).toEqual({ name: "admetos_brief", arguments: { urn: record } });
    expect(reviews).toEqual([]);
    expect(turn.status()).toMatchObject({ phase: "ready", remaining: 2, untrusted: label });
    const content = turn.context!.content;
    expect(Object.isFrozen(turn.context)).toBe(true);
    expect(JSON.parse(content)).toEqual({ untrusted: true, truncated: false, hasAliases: false, data: {
      kind: "work", title: graph.card.title,
      neighbours: [{ index: 1, depth: 1, kind: "person" }], links: [[0, "about", 1]],
    } });
    const first = turn.offer(["read"]);
    const read = await first.respond([proposal(first)]);
    expect(read.kind).toBe("read");
    const second = turn.offer(["change"]);
    const visible = JSON.stringify([turn.context, first.tools, read, second.tools]);
    for (const hidden of ["Do not forward", "Not shared", "Ada", "ada@example", "Before launch",
      "urn:", ADMETOS_ISSUER, "admetos_brief", "com.admetos", label.since, "requestId", input.requestId]) {
      expect(visible).not.toContain(hidden);
    }
    const write = await second.respond([proposal(second, { title: input.title }, "call2")]);
    expect(write).toMatchObject({ kind: "write", submission: { kind: "attempted", attempt: { untrusted: label } } });
    expect(reviews).toHaveLength(2);
    for (const review of reviews) {
      expect(review).toMatchObject({ action: { target: urn }, untrusted: label });
      expect(review.brief).toEqual({ urn: record, id: record, aliases: [], truncated: false, untrusted: label,
        bytes: new TextEncoder().encode(content).length });
      expect(Object.isFrozen(review.brief) && Object.isFrozen(review.brief?.aliases)).toBe(true);
    }
    expect(reviews[1]?.brief).toBe(reviews[0]?.brief);
    expect(sent.slice(-2).map(m => m.params._meta?.[UNTRUSTED_INPUT_META])).toEqual([label, label]);
    expect(JSON.stringify(store.snapshotForTests())).not.toContain(graph.card.title);
  });

  it("requires the exact other names and explicit acceptance of partial results", async () => {
    const { start, reviews, fetcher, result } = await withBrief();
    const patch = { ...graph, id: alias, url: link(alias), alsoKnownAs: [record], links: [[alias, "about", person]] };
    const reply = (extra: object) => ({ fetch: fetcher({ ...result, structuredContent: { ...patch, ...extra } }) });
    const pinned = { ...brief, aliases: [alias] };
    for (const [profile, changes] of [
      [brief, {}], [{ ...brief, aliases: [person] }, {}], [pinned, { truncated: true }],
      [{ ...pinned, allowTruncated: true }, { truncated: true, alsoKnownAs: [record, urn] }],
    ] as const) await expect(start(profile, reply(changes))).rejects.toMatchObject({ code: "precondition_failed", sent: true });
    const turn = await start({ ...pinned, expose: ["neighbours", "neighbourTitles", "recent", "openClaims"],
      allowTruncated: true }, reply({ truncated: true }));
    expect(JSON.parse(turn.context!.content)).toEqual({ untrusted: true, truncated: true, hasAliases: true, data: {
      neighbours: [{ index: 1, depth: 1, kind: "person", title: "Ada" }], links: [[0, "about", 1]],
      recent: graph.recent, openClaims: [{ title: "Before launch", due: latest.since }],
    } });
    const attempt = turn.offer(["change"]);
    await attempt.respond([proposal(attempt, { title: input.title })]);
    expect(reviews[0]).toMatchObject({ action: { target: urn }, brief: { urn: record, id: alias, aliases: [alias], truncated: true } });
  });

  it("takes a snapshot before the first await and rejects malformed or excessive profiles before credentials", async () => {
    const { start, token, sent } = await withBrief();
    const provider = vi.fn(() => token);
    for (const patch of [
      { urn: "not-a-name" }, { accept: ["everything"] }, { maxBytes: 0 }, { maxBytes: 16_385 }, { expose: [] },
      { expose: ["title", "title"] }, { expose: ["email"] }, { expose: ["neighbourTitles"] }, { aliases: [record] },
      { aliases: [person, person] }, { aliases: true }, { allowTruncated: 1 },
    ]) await expect(start({ ...brief, ...patch } as ModelBriefOptions, { token: provider }))
      .rejects.toMatchObject({ code: "invalid_argument" });
    await expect(start(brief, { token: provider, maxCalls: 1 })).rejects.toMatchObject({ code: "invalid_argument" });
    expect(provider).not.toHaveBeenCalled();
    const profile = { urn: record, expose: ["title"] as ("title" | "recent")[], aliases: [] as string[] };
    const opening = start(profile);
    profile.urn = person;
    profile.expose.push("recent");
    profile.aliases.push(alias);
    const turn = await opening;
    expect(sent[0]?.params.arguments).toEqual({ urn: record });
    expect(JSON.parse(turn.context!.content).data).toEqual({ title: graph.card.title });
    turn.close();
  });

  it("requires a fresh label, keeps newer retained input and enforces the complete UTF-8 budget", async () => {
    const { start, label, result, fetcher, reviews } = await withBrief();
    const next = { ...old, since: new Date(Date.now() + 1000).toISOString() };
    const full = await start(brief, { untrusted: next });
    const size = new TextEncoder().encode(full.context!.content).length;
    expect(size).toBeGreaterThan(full.context!.content.length);
    const use = full.offer(["read"]);
    await use.respond([proposal(use)]);
    expect(reviews[0]).toMatchObject({ untrusted: next, brief: { untrusted: label } });
    full.close();
    const exact = await start({ ...brief, maxBytes: size });
    expect(exact.context).toEqual(full.context);
    exact.close();
    await expect(start({ ...brief, maxBytes: size - 1 })).rejects.toMatchObject({ code: "payload_too_large", sent: true });
    for (const stamp of [undefined, old, { ...label, since: old.since }, { ...label, since: new Date(Date.now() + 120_000).toISOString() }]) {
      await expect(start(brief, { fetch: fetcher({ ...result, _meta: { [UNTRUSTED_OUTPUT_META]: stamp } }) }))
        .rejects.toMatchObject({ code: "invalid_response", sent: true });
    }
  });

  it("does not use an agent credential without the Graph scope, including after a rotation", async () => {
    const { start, host, sent, token, credentials } = await withBrief();
    await expect(start(brief, { token: host.token })).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(sent).toEqual([]);
    let current = token;
    const turn = await start(brief, { token: () => current });
    current = credentials;
    const offer = turn.offer(["read"]);
    await expect(offer.respond([proposal(offer)])).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(sent.map(m => m.params.name)).toEqual(["admetos_brief"]);
    expect(turn.signal.aborted).toBe(true);
  });

  it("never lets a proposal extend the context, change the target or skip the host decision", async () => {
    const { start, sent, reviews } = await withBrief();
    for (const injection of [{ urn: record }, { brief }, { untrusted: false }, { aliases: [person] }]) {
      const turn = await start();
      const offer = turn.offer(["change"]);
      await expect(offer.respond([proposal(offer, { title: input.title, ...injection })])).rejects.toMatchObject({ code: "invalid_argument" });
      expect(turn.signal.aborted).toBe(true);
    }
    expect(reviews).toEqual([]);
    const turn = await start(brief, { permit: request => !request.brief });
    const offer = turn.offer(["change"]);
    await expect(offer.respond([proposal(offer, { title: input.title })])).rejects.toMatchObject({ code: "forbidden" });
    expect(sent.every(m => m.params.name === "admetos_brief")).toBe(true);
  });
});

describe("separate agent host after an approval", () => {
  async function heldAgent() {
    const f = await fixture();
    const digest = await argumentsHash(input);
    const expiresAt = "2100-01-01T00:00:00.000Z";
    const reason = "policy.requires_approval";
    const binding = await recordHoldBinding({
      id: approval, expiresAt, orgId: TEST_ORG.id, principal: { kind: "agent", id: TEST_AGENT.id },
      subject: urn, tool: "change", argumentsHash: digest, idempotencyKey: input.requestId,
    });
    const log: string[] = [];
    let committed = false;
    const fetch: typeof globalThis.fetch = async (url, init) => {
      if (init?.method === "GET") {
        // The URL included in the pending result is never visited.
        expect(new URL(String(url)).pathname).toBe("/" + TEST_ORG.slug + "/approvals/" + approval + "/record");
        log.push("status");
        return Response.json({ holdVersion: 1, id: approval, status: "approved", expiresAt, binding });
      }
      const msg = JSON.parse(String(init?.body)) as Message;
      if (msg.method !== "tools/call" || msg.params.name === "admetos_describe") return f.settings.fetch!(url, init);
      const { name, arguments: args } = msg.params;
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: msg.id, result });
      log.push(name);
      const receipt = { receiptVersion: 1, id: "rec_000001", ...f.reviews[0]!.expected, committedAt: new Date().toISOString() };
      if (name === "demo_change") return reply({ isError: true, content: [], _meta: { [PENDING_APPROVAL_META]: true },
        structuredContent: {
          tool: name, argumentsHash: digest, traceId: "1".repeat(32), status: "pending_approval",
          obligations: [{ type: "approval", reason, count: 1, approvers: ["person"], distinctRoles: false,
            excludeRequester: true, argumentsHash: digest }], reasons: [{ code: reason }],
          receipt: { id: "r", at: expiresAt }, approval: { id: approval, expiresAt, url: "https://example.invalid/" },
        } });
      if (name === "demo_receipt") {
        expect(args).toEqual({ urn, requestId: input.requestId });
        return reply({ content: [], structuredContent: { receipt: committed ? receipt : null },
          _meta: { [UNTRUSTED_OUTPUT_META]: latest } });
      }
      expect(name).toBe("admetos_approval");
      expect(args).toEqual({ id: approval });
      expect(msg.params._meta).toBeUndefined();
      committed = true;
      return reply({ content: [], structuredContent: receipt });
    };
    const turn = await f.turn({ fetch });
    expect(await turn.submit("change", input, fixed)).toMatchObject({ kind: "attempted", attempt: { approval } });
    expect(turn.status().phase).toBe("closed");
    expect("resume" in turn).toBe(false);
    const opts = { ...f.settings, ...fixed, fetch, tool: "change" as const, input,
      receipt: { tool: "receipt" as const, keyArgument: "requestId" as const } };
    return { ...f, opts, log };
  }

  it("rechecks only two installed tools and presents the original edit for a fresh trusted decision", async () => {
    const { opts, log, sent, credentials } = await heldAgent();
    const token = vi.fn(() => credentials);
    let reviews = 0;
    const selected = { ...input };
    const start = resumeAgentChange(demo, { ...opts, input: selected, token, permit(request) {
      reviews++;
      expect(request).toMatchObject({ expected: { subject: urn, principal: { kind: "agent", id: TEST_AGENT.id } },
        untrusted: latest, proposalLabel: old, hold: { id: approval }, input, operation: fixed.idempotencyKey });
      return request.input.title === input.title;
    } });
    selected.title = "changed after review began";
    expect(await start).toMatchObject({ kind: "confirmed", via: "resume" });
    expect(reviews).toBe(1);
    expect(token).toHaveBeenCalledTimes(7);
    expect(sent.map((m) => m.params.arguments.name).sort()).toEqual(["demo_change", "demo_receipt"]);
    expect(log).toEqual(["demo_change", "demo_receipt", "status", "admetos_approval"]);
    expect(await resumeAgentChange(demo, { ...opts, permit: () => { throw Error("No new review"); } }))
      .toMatchObject({ kind: "confirmed", via: "receipt" });
    expect(log.filter((v) => v === "admetos_approval")).toHaveLength(1);
  });

  it("can still check a receipt but never resumes into production after policy changes", async () => {
    const { opts, log } = await heldAgent();
    const permit = vi.fn(() => true);
    await expect(resumeAgentChange(production, { ...opts, permit }))
      .resolves.toMatchObject({ kind: "blocked", reason: "declined" });
    expect(log).toEqual(["demo_change", "demo_receipt", "status"]);
    expect(permit).not.toHaveBeenCalled();
  });

  it("stops if the credential changes after host review and never asks twice", async () => {
    const { opts, issuer, credentials, log } = await heldAgent();
    const wrong = await issuer.agentToken({ audience, agent: { id: "agt_other0001", name: "Other" } });
    let active = credentials;
    const result = await resumeAgentChange(demo, { ...opts, token: () => active, permit() {
      active = wrong;
      return true;
    } });
    expect(result).toMatchObject({ kind: "indeterminate", attempt: { continuation: "claimed" } });
    expect(await resumeAgentChange(demo, { ...opts, permit: () => true })).toMatchObject({ kind: "observe" });
    expect(log).toEqual(["demo_change", "demo_receipt", "status", "demo_receipt"]);
  });

  it("requires the chosen writer and matching reader and does not relax the catalog check", async () => {
    const { opts, log } = await heldAgent();
    // @ts-expect-error Irreversible tools cannot enter the agent host.
    await expect(resumeAgentChange(demo, { ...opts, tool: "irreversible", permit: () => true })).rejects.toMatchObject({ code: "forbidden" });
    await expect(resumeAgentChange(demo, { ...opts, permit: () => true, catalogCheck: "page" }))
      .rejects.toMatchObject({ code: "unavailable" });
    expect(log).toEqual(["demo_change"]);
  });
});
