import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPair, SignJWT, type JWTPayload, type JWTHeaderParameters } from "jose";
import {
  ApprovalOpen, ApprovalState, POLICY_AUDIENCE, POLICY_SCOPE, PolicyDecision, PolicyRequest, type ApprovalOutcome,
} from "@admetos/contracts";
import { createMcpPolicyHandler, type McpPolicyOptions } from "../src/mcp-policy.js";

const issuer = "https://accounts.example.invalid", base = "https://policy.example.invalid/tenant";
const root = base + "/api/v2/", clientId = "client_test_gateway";
const org = "org_a+b/1", handle = "apr_" + "e".repeat(26);
const location = "approvals/" + handle, query = "?org=" + encodeURIComponent(org);
const at = "2026-12-06T12:00:00.000Z";
const traceId = "a".repeat(32), hash = "sha256:" + "4".repeat(64);
const request = PolicyRequest.parse({
  version: 1, context: { traceId, at },
  action: { app: "drive", tool: "list_files", declared: true, irreversible: false, areas: [], effect: "read", argumentsHash: hash },
  principal: { kind: "person", id: "person_example", role: "member", scopes: ["drive:read"], delegation: [],
    org: { id: org, slug: "example" } },
});
const decision = PolicyDecision.parse({
  version: 1, decision: "allow", traceId, reasons: [{ code: "policy.allowed" }],
  obligations: [], receipt: { id: "pdr_example", at }, maxAgeSeconds: 0,
});
const opening = ApprovalOpen.parse({
  handle, request, receipt: decision.receipt, expiresAt: "2026-12-07T12:00:00.000Z",
  obligations: [{ type: "approval", reason: "policy.requires_approval", argumentsHash: hash, count: 2,
    approvers: ["person"], distinctRoles: false, excludeRequester: true }],
});
const state = ApprovalState.parse({
  handle, orgId: org, status: "pending", expiresAt: opening.expiresAt, votes: [],
  obligations: opening.obligations, argumentsHash: hash,
});
const outcome: ApprovalOutcome = { outcome: "refused", traceId };
let pair: Awaited<ReturnType<typeof generateKeyPair>>, valid: string;
async function sign(patch: JWTPayload = {}, header: Partial<JWTHeaderParameters> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: issuer, iat: now, exp: now + 300, aud: POLICY_AUDIENCE, scope: POLICY_SCOPE, azp: clientId,
    sub: clientId, app: "mcp", client_id: clientId, jti: "fixture", ...patch })
    .setProtectedHeader({ alg: "ES256", typ: "at+jwt", kid: "fixture", ...header })
    .sign(pair.privateKey);
}

beforeAll(async () => {
  pair = await generateKeyPair("ES256");
  valid = await sign();
});

function fixture() {
  const calls: unknown[][] = [];
  const options: McpPolicyOptions = {
    issuer, clientId, base, jwks: async () => pair.publicKey,
    policy: { async decide(value) { calls.push(["decide", value]); return decision; } },
    approvals: {
      async open(input) { calls.push(["open", input]); return state; },
      async state(id, key) { calls.push(["state", id, key]); return state; },
      async report(id, key, input) { calls.push(["report", id, key, input]); },
    },
  };
  return { options, calls };
}

function submit(path = "enforce", data: unknown = request, cfg: {
  token?: string; trace?: string; method?: string; raw?: string; signal?: AbortSignal; headers?: Record<string, string>;
} = {}) {
  const method = cfg.method ?? "POST";
  return new Request(root + path, { method, signal: cfg.signal,
    headers: { authorization: "Bearer " + (cfg.token ?? valid), "content-type": "application/json",
      traceparent: "00-" + (cfg.trace ?? traceId) + "-abcdef0123456789-01", ...cfg.headers },
    ...(method === "GET" ? {} : { body: cfg.raw ?? JSON.stringify(data) }),
  });
}

async function closed(response: Response, expected: number) {
  expect(response.status).toBe(expected);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toBe("");
}

describe("policy service boundary", () => {
  it("passes only typed inputs to the four owner operations", async () => {
    const { options, calls } = fixture();
    const fetch = createMcpPolicyHandler({ ...options, base: base + "/" });
    const evaluated = await fetch(submit());
    expect(evaluated.status).toBe(200);
    expect(evaluated.headers.get("cache-control")).toBe("no-store");
    expect(await evaluated.json()).toEqual(decision);
    const pending = await fetch(submit("approvals", opening));
    expect(pending.status).toBe(201);
    expect(await pending.json()).toEqual(state);
    expect(await (await fetch(submit(location + query, null, { method: "GET" }))).json()).toEqual(state);
    await closed(await fetch(submit(location + "/outcome" + query, outcome)), 204);
    expect(calls).toEqual([["decide", request], ["open", opening], ["state", org, handle], ["report", org, handle, outcome]]);
    expect(JSON.stringify(calls)).not.toContain(valid);
  });

  it("fixes the issuer, client, signature profile and exact single-resource machine grant", async () => {
    const { options, calls } = fixture();
    const fetch = createMcpPolicyHandler(options);
    const now = Math.floor(Date.now() / 1000);
    for (const change of [
      { sub: "person" }, { client_id: "another-client" }, { azp: "other" }, { app: "drive" }, { org: {} },
      { iss: "https://other.invalid" }, { aud: "https://elsewhere.invalid" }, { aud: [POLICY_AUDIENCE, "other"] },
      { aud: [POLICY_AUDIENCE] }, { scope: "org:read" }, { scope: POLICY_SCOPE + " drive:read" }, { cnf: {} },
      { iat: now + 120 }, { exp: now - 5 }, { iat: now - 10, exp: now + 291 },
      { iat: now - 1.5 }, { exp: now + 4.5 }, { exp: undefined }, { jti: "" }, { jti: undefined },
    ]) await closed(await fetch(submit("enforce", request, { token: await sign(change) })), 403);
    for (const header of [{ kid: "" }, { kid: undefined }, { typ: "JWT" }, { x5u: "https://untrusted.invalid" }]) {
      await closed(await fetch(submit("enforce", request, { token: await sign({}, header) })), 403);
    }
    const other = await generateKeyPair("ES256");
    await closed(await createMcpPolicyHandler({ ...options, jwks: async () => other.publicKey })(submit()), 403);
    await closed(await fetch(submit("enforce", request, { token: "x".repeat(4097) })), 403);
    const missing = submit();
    missing.headers.delete("authorization");
    const challenge = await fetch(missing);
    expect(challenge.headers.get("www-authenticate")).toBe("Bearer");
    await closed(challenge, 401);
    expect(calls).toEqual([]);
  });

  it("rejects ambiguous routes and unreviewed service configuration", async () => {
    const { options, calls } = fixture();
    for (const patch of [{ clientId: "" }, { clientId: "a b" }, { base: "http://example.org" },
      { base: base + "?value=1" }, { base: base + "/../other" }, { issuer: "https://user@example.org" }]) {
      expect(() => createMcpPolicyHandler({ ...options, ...patch })).toThrow();
    }
    const send = createMcpPolicyHandler(options);
    for (const path of ["enforce?", "enforce/", "approvals/", "approvals#name", "approvals/?org=test",
      location, location + "?org=%00", location + "?org=", location + query + "&org=other", location + "?org=a+b", location + "?org=%41",
      location + "?org=%GG", location + "?org=" + "a".repeat(201), location + "/outcome" + query]) {
      const req = submit(path, null, { method: path.startsWith(location) ? "GET" : "POST" });
      await closed(await send(req), 404);
    }
    await closed(await send(submit(location + query)), 404);
    await closed(await send(new Request("https://other.invalid/tenant/api/v2/enforce")), 404);
    expect(calls).toEqual([]);
  });

  it("rejects unknown fields, duplicate names, oversized bodies and uncorrelated messages", async () => {
    const { options, calls } = fixture();
    const send = createMcpPolicyHandler(options);
    const altered = { ...request, principal: { ...request.principal, unreviewed: true } };
    const duplicate = '{"version":1,' + JSON.stringify(request).slice(1);
    for (const message of [
      submit("enforce", altered), submit("enforce", request, { raw: duplicate }),
      submit("enforce", request, { trace: "b".repeat(32) }),
      submit("enforce", request, { headers: { traceparent: "00-" + traceId + "-0000000000000000-01" } }),
      submit("enforce", request, { raw: "[".repeat(100) + "]".repeat(100) }),
      submit("approvals", { ...opening, receipt: { ...opening.receipt, id: "two words" } }),
      submit("approvals", { ...opening, obligations: [{ ...opening.obligations[0], argumentsHash: "sha256:" + "5".repeat(64) }] }),
      submit("approvals", opening, { trace: "d".repeat(32) }),
      submit(location + "/outcome" + query, outcome, { trace: "e".repeat(32) }),
      submit(location + "/outcome" + query, { ...outcome, body: "foreign data" }),
    ]) await closed(await send(message), 400);
    await closed(await send(submit("enforce", request, { raw: "x".repeat(262145) })), 413);
    await closed(await send(submit("enforce", request, { headers: { "content-type": "text/plain" } })), 415);
    await closed(await send(submit("enforce", request, { headers: { "content-encoding": "gzip" } })), 415);
    expect(calls).toEqual([]);
  });

  it("checks agent and member identity consistently for decisions and approval requests", async () => {
    const { options, calls } = fixture();
    const send = createMcpPolicyHandler(options);
    const agent = { ...request.principal, kind: "agent", id: "agt_12345678", role: "agent" };
    for (const principal of [
      { ...request.principal, role: "agent" }, { ...agent, role: "owner" }, { ...agent, id: "unknown" },
      { ...agent, teams: ["tem_" + "a".repeat(26)] }, { ...agent, org: { ...agent.org, id: "a\nb" } },
    ]) {
      const invalid = { ...request, principal };
      await closed(await send(submit("enforce", invalid)), 400);
      await closed(await send(submit("approvals", { ...opening, request: invalid })), 400);
    }
    expect(calls).toEqual([]);
    expect((await send(submit("enforce", { ...request, principal: agent }))).status).toBe(200);
  });

  it("reconciles replies with the original input and projects no owner errors", async () => {
    const { options } = fixture();
    const send = createMcpPolicyHandler(options);
    options.policy.decide = async q => {
      q.context.traceId = "b".repeat(32);
      return { ...decision, traceId: q.context.traceId };
    };
    await closed(await send(submit()), 502);
    options.policy.decide = async () => ({ ...decision, reasons: [{ code: "policy.denied" }] });
    await closed(await send(submit()), 502);
    options.policy.decide = async () => ({ ...decision, maxAgeSeconds: 1 });
    await closed(await send(submit("enforce", { ...request, context: { ...request.context, mandate: "mnd_" + "e".repeat(26) } })), 502);
    for (const extra of [{ orgId: "another" }, { handle: "apr_" + "x".repeat(26) }, { raw: "hidden" },
      { argumentsHash: "sha256:" + "b".repeat(64) }]) {
      options.approvals.state = async () => ({ ...state, ...extra });
      await closed(await send(submit(location + query, null, { method: "GET" })), 502);
    }
    options.approvals.open = async row => {
      row.obligations[0]!.count = 1;
      return { ...state, obligations: row.obligations };
    };
    await closed(await send(submit("approvals", opening)), 502);
    options.approvals.state = async () => null;
    await closed(await send(submit(location + query, null, { method: "GET" })), 404);
    options.policy.decide = async () => { throw Error("private service details"); };
    await closed(await send(submit()), 503);
  });

  it("applies the decision and approval deadlines even to an unresponsive verifier", async () => {
    const { options, calls } = fixture();
    const send = createMcpPolicyHandler({ ...options, jwks: () => new Promise<CryptoKey>(() => {}) });
    vi.useFakeTimers();
    try {
      const waiting = new Set<string>();
      for (const [operation, message] of [
        ["decision", submit()], ["approval", submit(location + query, null, { method: "GET" })],
      ] as const) {
        waiting.add(operation);
        void send(message).then(result => {
          if (result.status === 504 && !result.body) waiting.delete(operation);
        });
      }
      await vi.advanceTimersByTimeAsync(1499);
      expect(waiting.size).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect([...waiting]).toEqual(["approval"]);
      await vi.advanceTimersByTimeAsync(1500);
      expect(waiting.size).toBe(0);
      expect(calls).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("honors cancellation before verification completes and during a pending owner operation", async () => {
    const { options, calls } = fixture();
    const stop = new AbortController();
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const send = createMcpPolicyHandler({ ...options, jwks: async () => { await wait; return pair.publicKey; } });
    const operation = send(submit("enforce", request, { signal: stop.signal }));
    stop.abort();
    await closed(await operation, 504);
    finish();
    await closed(await send(submit("enforce", request, { signal: stop.signal })), 504);
    let admitted!: () => void, observed: AbortSignal | undefined;
    const started = new Promise<void>(resolve => { admitted = resolve; });
    const halt = new AbortController();
    options.policy.decide = async (_value, signal) => {
      observed = signal;
      admitted();
      return new Promise<PolicyDecision>(() => {});
    };
    const pending = createMcpPolicyHandler(options)(submit("enforce", request, { signal: halt.signal }));
    await started;
    halt.abort();
    await closed(await pending, 504);
    expect(observed?.aborted).toBe(true);
    expect(calls).toEqual([]);
  });
});
