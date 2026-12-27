import { describe, it, expect, expectTypeOf, vi } from "vitest";
import {
  IDEMPOTENCY_META, MANDATE_META, MCP_AUDIENCE, PENDING_APPROVAL_META, RecordReceipt, UNTRUSTED_INPUT_META,
  UNTRUSTED_OUTPUT_META, argumentsHash,
} from "@admetos/contracts";
import { openAgentTurn, type AgentReview, type AgentTool, type AgentTurnOptions } from "@admetos/sdk/agent";
import { defineApp } from "@admetos/sdk/app";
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
      const current = await turn({ fetch: async (url, init) => {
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
      } });
      expect(await current.submit("change", input, fixed)).toMatchObject({ kind: "attempted", outcome: { kind: mode } });
      expect(current.status().phase).toBe("closed");
      await expect(current.submit("change", input, fixed)).rejects.toThrow();
      expect(await (await turn()).submit("change", input, fixed)).toMatchObject({ kind: "observe" });
      expect(calls).toBe(1);
    });
  }
});
