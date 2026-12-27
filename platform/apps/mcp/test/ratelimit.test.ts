import { describe, expect, it } from "vitest";
import { logLine, runWithTrace, startTrace } from "@admetos/sdk/trace";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { RATE_LIMITED, createGateway, type Accounts, type Caller } from "../src/gateway.js";
import { DEFAULT_GATEWAY_LIMITS, addressBucket, gatewayLimits, type GatewayLimits } from "../src/limits.js";

const ORIGIN = "https://mcp.admetos.org";
const ACME = { id: "org_acme0001", slug: "acme", name: "Acme", role: "owner" as const };
const GLOBEX = { id: "org_globex01", slug: "globex", name: "Globex", role: "owner" as const };

/** Tokens are names here: the limits run after verification, so a real JWT adds nothing. */
const CALLERS: Record<string, Caller> = {
  "tok-ada": { kind: "person", sub: "usr_ada00001", org: ACME, scope: "openid" },
  "tok-bob": { kind: "person", sub: "usr_bob00001", org: ACME, scope: "openid" },
  "tok-bot": { kind: "agent", sub: "agent:agt_live_bot00001", org: { ...ACME, role: "agent" }, scope: "org:read" },
  "tok-globex": { kind: "person", sub: "usr_ada00001", org: GLOBEX, scope: "openid" },
};

const noAccounts: Accounts = {
  catalog: async () => [],
  exchange: async () => {
    throw new Error("not used");
  },
  graphToken: async () => {
    throw new Error("not used");
  },
};

const SMALL: GatewayLimits = {
  windowSeconds: 60,
  defaults: { call: { principal: 3, org: 5 }, list: { principal: 2, org: 4 } },
  orgs: {},
  unauthenticated: 2,
};

function world(opts: { enterprise?: boolean; limits?: GatewayLimits; limiter?: RateLimiter } = {}) {
  let clock = 1_800_000_000_000;
  const logs: Record<string, unknown>[] = [];
  const lines: string[] = [];
  const gateway = createGateway({
    origin: ORIGIN, enterprise: opts.enterprise,
    issuer: "https://accounts.admetos.org",
    verify: async (token) => {
      const c = CALLERS[token];
      if (!c) throw new Error("bad token");
      return c;
    },
    accounts: noAccounts,
    fetch: async () => {
      throw new Error("no network");
    },
    resolve: async () => {
      throw new Error("no network");
    },
    now: () => clock,
    limiter: opts.limiter ?? memoryLimiter({ now: () => clock }),
    limits: opts.limits ?? SMALL,
    log: (e) => {
      logs.push(e);
      lines.push(logLine("info", "mcp", "gateway", e));
    },
  });

  async function send(token: string | undefined, method: string, params: Record<string, unknown> = {}, init: { slug?: string; ip?: string; id?: unknown } = {}) {
    const res = await gateway.fetch(
      new Request(`${ORIGIN}/${init.slug ?? "acme"}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": init.ip ?? "203.0.113.7",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: init.id ?? 7, method, params }),
      }),
    );
    const text = await res.text();
    return { status: res.status, retryAfter: res.headers.get("retry-after"), json: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }
  /** A core tool call answered without any network: describing a core tool. */
  const call = (token: string, init: { id?: unknown } = {}) => send(token, "tools/call", { name: "admetos_describe", arguments: { name: "admetos_search" } }, init);
  const list = (token: string) => send(token, "tools/list");

  return { gateway, send, call, list, logs, lines, advance: (ms: number) => (clock += ms) };
}

describe("authenticated limits", () => {
  it("passes under the limit, then answers 429 with Retry-After and a JSON-RPC error", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) expect((await w.call("tok-ada")).status).toBe(200);
    const r = await w.call("tok-ada", { id: "req-4" });
    expect(r.status).toBe(429);
    // 3 a minute refill one every 20 seconds.
    expect(r.retryAfter).toBe("20");
    expect(r.json).toEqual({
      jsonrpc: "2.0",
      id: "req-4",
      error: { code: RATE_LIMITED, message: "Too many requests. Retry after 20 seconds.", data: { retryAfter: 20 } },
    });
    expect(w.logs.at(-1)).toEqual({ event: "mcp.rate_limited", class: "call", limit: "principal", org: ACME.id, principal: "person", retryAfter: 20 });

    w.advance(19_999);
    expect((await w.call("tok-ada")).status).toBe(429);
    w.advance(1);
    expect((await w.call("tok-ada")).status).toBe(200);
  });

  it("gives every principal its own bucket", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) expect((await w.call("tok-ada")).status).toBe(200);
    expect((await w.call("tok-ada")).status).toBe(429);
    expect((await w.call("tok-bot")).status).toBe(200);
  });

  it("caps the org across its principals", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) expect((await w.call("tok-ada")).status).toBe(200);
    expect((await w.call("tok-bot")).status).toBe(200);
    expect((await w.call("tok-bob")).status).toBe(200);
    // Bob is well under his own cap; the org's five are spent.
    const r = await w.call("tok-bob");
    expect(r.status).toBe(429);
    expect(w.logs.at(-1)).toMatchObject({ event: "mcp.rate_limited", limit: "org", org: ACME.id });
    // Another org is untouched, even for the same person.
    expect((await w.send("tok-globex", "tools/call", { name: "admetos_describe", arguments: { name: "admetos_call" } }, { slug: "globex" })).status).toBe(200);
  });

  it("does not count a refused request", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) await w.call("tok-ada");
    for (let i = 0; i < 5; i++) expect((await w.call("tok-ada")).status).toBe(429);
    // Ada's refusals spent none of the org's room.
    expect((await w.call("tok-bob")).status).toBe(200);
    expect((await w.call("tok-bob")).status).toBe(200);
  });

  it("counts initialize and listing apart from tool calls", async () => {
    const w = world();
    expect((await w.send("tok-ada", "initialize", { protocolVersion: "2025-11-25" })).status).toBe(200);
    expect((await w.list("tok-ada")).status).toBe(200);
    const r = await w.send("tok-ada", "ping");
    expect(r.status).toBe(429);
    expect(r.retryAfter).toBe("30");
    expect(w.logs.at(-1)).toMatchObject({ class: "list", limit: "principal" });
    expect((await w.call("tok-ada")).status).toBe(200);
  });

  it("counts an agent by its id and names it in the log line", async () => {
    const w = world();
    for (let i = 0; i < 2; i++) await w.list("tok-bot");
    expect((await w.list("tok-bot")).status).toBe(429);
    expect(w.logs.at(-1)).toMatchObject({ principal: "agent", agent: "agent:agt_live_bot00001" });
  });

  it("counts a valid token at another org's address against its own org", async () => {
    const w = world();
    for (let i = 0; i < 2; i++) expect((await w.send("tok-ada", "ping", {}, { slug: "globex" })).status).toBe(403);
    expect((await w.send("tok-ada", "ping", {}, { slug: "globex" })).status).toBe(429);
  });

  it("raises one org's caps from configuration", async () => {
    const limits = { ...SMALL, orgs: gatewayLimits(JSON.stringify({ [ACME.id]: { call: { principal: 4, org: 10 } } })).orgs };
    const w = world({ limits });
    for (let i = 0; i < 4; i++) expect((await w.call("tok-ada")).status).toBe(200);
    expect((await w.call("tok-ada")).status).toBe(429);
    // The list class keeps the default.
    for (let i = 0; i < 2; i++) expect((await w.list("tok-ada")).status).toBe(200);
    expect((await w.list("tok-ada")).status).toBe(429);
  });
});

describe("unauthenticated limit", () => {
  it("counts requests without a valid token per address, stricter than any token", async () => {
    const w = world();
    expect((await w.send(undefined, "initialize")).status).toBe(401);
    expect((await w.send("tok-forged", "initialize")).status).toBe(401);
    const r = await w.send("tok-forged", "initialize");
    expect(r.status).toBe(429);
    expect(r.retryAfter).toBe("30");
    expect(r.json).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: RATE_LIMITED, data: { retryAfter: 30 } } });
    expect(w.logs.at(-1)).toEqual({ event: "mcp.rate_limited", class: "unauthenticated", limit: "address", retryAfter: 30 });
    // Discovery and unknown paths count too.
    expect((await w.gateway.fetch(new Request(`${ORIGIN}/.well-known/oauth-protected-resource/acme`, { headers: { "cf-connecting-ip": "203.0.113.7" } }))).status).toBe(429);
    // Another address has its own room; a valid token from the same address is not held back.
    expect((await w.send(undefined, "initialize", {}, { ip: "198.51.100.9" })).status).toBe(401);
    expect((await w.call("tok-ada")).status).toBe(200);
  });

  it("puts every address in one IPv6 /64 in one bucket", async () => {
    const w = world();
    expect((await w.send(undefined, "ping", {}, { ip: "2001:db8:1:2::1" })).status).toBe(401);
    expect((await w.send(undefined, "ping", {}, { ip: "2001:db8:1:2:ffff:ffff:ffff:fffe" })).status).toBe(401);
    expect((await w.send(undefined, "ping", {}, { ip: "2001:0db8:0001:0002:abcd::9" })).status).toBe(429);
    expect((await w.send(undefined, "ping", {}, { ip: "2001:db8:1:3::1" })).status).toBe(401);
  });

  it("has a default far below any authenticated cap", () => {
    const { unauthenticated, defaults } = DEFAULT_GATEWAY_LIMITS;
    expect(unauthenticated).toBeLessThan(defaults.list.principal);
    expect(addressBucket("::ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(addressBucket("2001:db8::")).toBe("2001:db8:0:0::/64");
  });
});

describe("when the limiter fails", () => {
  const broken: RateLimiter = {
    take: async () => {
      throw new Error("rate limiter timed out");
    },
  };

  it("fails closed for unauthenticated requests: 503 with Retry-After", async () => {
    const w = world({ limiter: broken });
    const r = await w.send(undefined, "initialize");
    expect(r.status).toBe(503);
    expect(r.retryAfter).toBe("5");
    expect(r.json).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32603 } });
    expect(w.logs.at(-1)).toEqual({ event: "mcp.ratelimit_unavailable", class: "unauthenticated", failed: "closed", reason: "rate limiter timed out" });
  });

  it("refuses verified calls and discovery in enterprise mode during an outage", async () => {
    const w = world({ limiter: broken, enterprise: true });
    for (const method of ["initialize", "tools/list", "tools/call"]) {
      const r = await w.send("tok-ada", method, { name: "admetos_search" });
      expect(r.status).toBe(503);
      expect(r.retryAfter).toBe("5");
      expect(w.logs.at(-1)).toMatchObject({ event: "mcp.ratelimit_unavailable", failed: "closed" });
    }
  });

  it("fails open for verified callers, with one log line", async () => {
    const w = world({ limiter: broken });
    for (let i = 0; i < 10; i++) expect((await w.call("tok-ada")).status).toBe(200);
    expect(w.logs.at(-1)).toEqual({ event: "mcp.ratelimit_unavailable", class: "call", org: ACME.id, failed: "open", reason: "rate limiter timed out" });
  });
});

describe("the refusal's log line", () => {
  it("carries the trace id and never the token or the arguments", async () => {
    const w = world();
    const trace = startTrace("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
    await runWithTrace("mcp", trace, async () => {
      for (let i = 0; i < 4; i++) await w.send("tok-ada", "tools/call", { name: "admetos_describe", arguments: { name: "admetos_search", secret: "s3cr3t-argument" } });
    });
    const line = w.lines.at(-1)!;
    expect(JSON.parse(line)).toMatchObject({ traceId: "4bf92f3577b34da6a3ce929d0e0e4736", event: "mcp.rate_limited" });
    expect(line).not.toContain("tok-ada");
    expect(line).not.toContain("s3cr3t-argument");
    expect(line).not.toContain("usr_ada00001");
  });
});
