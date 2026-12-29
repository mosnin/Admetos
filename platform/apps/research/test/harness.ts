import { CatalogEntry, researchPrices } from "@admetos/contracts";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createApp, type Principal } from "../src/app.js";
import { fakeCatalog } from "../src/catalog.js";
import type { ResearchLimits } from "../src/limits.js";
import { memoryMeter } from "../src/meter.js";
import { fakeResearch } from "../src/providers.js";
import { testD1 } from "./d1.js";

export const ORG_A = "org_aaaaaaaa";
export const ORG_B = "org_bbbbbbbb";
export const AGENT = "agt_0123456789abcdef";
export const WEBHOOK_SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;

/** Tokens are named, not signed, here: the verifier is a port, and its real adapter is tested in Accounts and the SDK. */
export const PRINCIPALS: Record<string, Principal> = {
  scalar: { org: ORG_A, app: "scalar", scopes: ["research:read", "research:run", "catalog:call"], kind: "app", id: "scalar", agentId: null },
  operate: { org: ORG_A, app: "operate", scopes: ["research:read", "research:run"], kind: "app", id: "operate", agentId: null },
  agent: { org: ORG_A, app: "govern", scopes: ["research:read", "research:run"], kind: "agent", id: AGENT, agentId: AGENT },
  person: { org: ORG_A, app: "mcp", scopes: ["research:read"], kind: "person", id: "usr_ada", agentId: null },
  globex: { org: ORG_B, app: "scalar", scopes: ["research:read", "research:run", "catalog:call"], kind: "app", id: "scalar", agentId: null },
  none: { org: ORG_A, app: "notes", scopes: ["org:read"], kind: "app", id: "notes", agentId: null },
};

export const ENTRIES: CatalogEntry[] = [
  { id: "treg.web.backlinks.summary", title: "Backlink summary", description: "Backlinks for a domain", kind: "routed", ownAccount: false, method: "POST", costMicros: 13_334, async: false },
  { id: "apollo.people-match", title: "Person match", description: "Find a person by name and company", kind: "data", ownAccount: false, method: "GET", costMicros: 30_000, async: false },
  { id: "instagram.post-publish", title: "Publish a post", description: "Publish to instagram", kind: "action", ownAccount: true, method: "POST", costMicros: 0, async: false },
  { id: "meta-ads.campaign-delete", title: "Delete a campaign", description: "ads", kind: "account", ownAccount: true, method: "DELETE", costMicros: 0, async: false },
  { id: "video.render-slow", title: "Render a video", description: "slow job", kind: "utility", ownAccount: false, method: "POST", costMicros: 10_000, async: true },
];

export function harness(opts: { verify?: (token: string, mcpRequest?: Request) => Promise<Principal>; fundedOrg?: string; balance?: number; limiter?: RateLimiter; limits?: ResearchLimits; noProvider?: boolean; noMeter?: boolean } = {}) {
  const { d1, raw } = testD1();
  const state = { clock: Date.UTC(2026, 11, 8, 12, 0, 0) };
  const provider = fakeResearch();
  const catalog = fakeCatalog(ENTRIES);
  const meter = memoryMeter({ [ORG_A]: opts.balance ?? 10_000_000, [ORG_B]: 10_000_000, ...(opts.fundedOrg ? { [opts.fundedOrg]: opts.balance ?? 10_000_000 } : {}) });
  const { app, service } = createApp({
    db: d1,
    provider: opts.noProvider ? null : provider,
    catalog,
    meter: opts.noMeter ? null : meter,
    prices: researchPrices(),
    webhookUrl: "https://research.admetos.org/v1/webhooks/parallel",
    webhookSecret: WEBHOOK_SECRET,
    verify: opts.verify ?? (async (t) => {
      const p = PRINCIPALS[t];
      if (!p) throw new Error("bad token");
      return p;
    }),
    limiter: opts.limiter ?? memoryLimiter({ now: () => state.clock }),
    ...(opts.limits ? { limits: opts.limits } : {}),
    now: () => state.clock,
  });

  async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.request(path, {
      method,
      headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as any, headers: res.headers };
  }

  const rows = (sql: string, ...args: (string | number)[]) => raw.prepare(sql).all(...args) as any[];
  return { app, service, call, provider, catalog, meter, raw, d1, rows, state };
}
