import { CARDS_AUDIENCE, CARDS_PAY_SCOPE, type CardOwner, type GrantLimits } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { mockIssuer, orgClaim, type MockIssuer } from "@admetos/conformance";
import { createApp } from "../src/app.js";
import { fakeProvider, type FakeProvider } from "../src/fake.js";
import { vaultService } from "../src/service.js";
import type { Vault } from "../src/vault.js";
import { testD1 } from "./d1.js";

/**
 * One vault on an in-memory database, the offline fake provider, a clock the
 * test moves, and the mock issuer for tokens. No network.
 */
export const ORG = "org_acme0001";
export const OTHER_ORG = "org_other001";
export const ADA = "usr_ada00001";
export const BOB = "usr_bob00001";
export const AGENT = { id: "agt_buyer001", name: "Buyer" };
export const OTHER_AGENT = { id: "agt_other001", name: "Other" };
export const PERSONAL: CardOwner = { kind: "person", userId: ADA };
export const WORKSPACE: CardOwner = { kind: "org", orgId: ORG };

export interface World {
  vault: Vault;
  fake: FakeProvider;
  raw: ReturnType<typeof testD1>["raw"];
  service: ReturnType<typeof vaultService>;
  app: ReturnType<typeof createApp>;
  iss: MockIssuer;
  clock: { t: number };
  /** Add a card through the hosted page, as a person would. */
  addCard(owner?: CardOwner, opts?: { last4?: string; orgId?: string; by?: string; providerUserId?: string }): Promise<string>;
  grant(cardId: string, limits?: Partial<GrantLimits>, opts?: { owner?: CardOwner; orgId?: string; agentId?: string }): Promise<string>;
  agentToken(agent?: { id: string; name: string }, org?: string, scope?: string): Promise<string>;
  personToken(userId: string, role?: "owner" | "admin" | "member", org?: string): Promise<string>;
  mcp(token: string, method: string, params?: unknown): Promise<{ status: number; json: Record<string, unknown> }>;
  tool(token: string, name: string, args?: unknown): Promise<{ isError?: boolean; structuredContent: Record<string, unknown> }>;
  outbox(): { type: string; org_id: string; data: Record<string, unknown> }[];
  audit(): { action: string; actor_type: string; target: string }[];
}

export async function world(opts: { mcpIssuer?: Pick<import("@admetos/sdk/auth").AdmetosAuthOptions, "issuer" | "jwks">; categoryLocks?: boolean } = {}): Promise<World> {
  const { d1, raw } = testD1();
  const clock = { t: Date.parse("2026-12-08T12:00:00Z") };
  const now = () => clock.t;
  const fake = fakeProvider({ now, ...(opts.categoryLocks !== undefined ? { categoryLocks: opts.categoryLocks } : {}) });
  const vault: Vault = { db: d1, provider: fake, publicUrl: "https://cards.test", now };
  const iss = await mockIssuer();
  const person = admetosVerifier({ issuer: iss.issuer, audience: CARDS_AUDIENCE, jwks: iss.jwks, ...opts.mcpIssuer });
  const app = createApp({
    vault,
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: iss.issuer, audience: CARDS_AUDIENCE, jwks: iss.jwks, ...opts.mcpIssuer, needs: [CARDS_PAY_SCOPE] }),
    verifyPerson: (t, mcpRequest) => person.verifyAccessToken(t, [CARDS_PAY_SCOPE], mcpRequest),
    limiter: memoryLimiter({ now }),
  });
  const service = vaultService(vault);
  let rpc = 0;

  const w: World = {
    vault,
    fake,
    raw,
    service,
    app,
    iss,
    clock,
    async addCard(owner = PERSONAL, o = {}) {
      const by = o.by ?? ADA;
      const started = await service.startEnrollment(owner, o.orgId ?? ORG, by);
      if (!started.ok) throw new Error(started.message);
      const sessionId = new URL(started.value.url).searchParams.get("vs")!;
      fake.completeEnrollment(sessionId, { brand: "visa", last4: o.last4 ?? "1234", expMonth: 4, expYear: 2031 }, o.providerUserId ? { providerUserId: o.providerUserId } : {});
      const view = await service.view(owner);
      const card = view.cards.find((c) => c.last4 === (o.last4 ?? "1234"));
      if (!card) throw new Error("card not added");
      return card.id;
    },
    async grant(cardId, limits = {}, o = {}) {
      const r = await service.grant(
        o.owner ?? PERSONAL,
        {
          cardId,
          orgId: o.orgId ?? ORG,
          agentId: o.agentId ?? AGENT.id,
          limits: { currency: "USD", perPayment: 5_000, periodLimit: 10_000, period: "day", merchants: [], categories: [], expiresAt: new Date(clock.t + 30 * 24 * 3600_000).toISOString(), ...limits },
        },
        ADA,
      );
      if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
      return r.value.grantId;
    },
    agentToken: (agent = AGENT, org = ORG, scope = CARDS_PAY_SCOPE) => iss.agentToken({ audience: CARDS_AUDIENCE, agent, org, scope }),
    personToken: (userId, role = "admin", org = ORG) => iss.accessToken({ audience: CARDS_AUDIENCE, sub: userId, org: orgClaim(org, role), scope: `openid ${CARDS_PAY_SCOPE}` }),
    async mcp(token, method, params) {
      const res = await app.request("https://cards.test/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, ...(params !== undefined ? { params } : {}) }),
      });
      return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
    },
    async tool(token, name, args = {}) {
      const r = await w.mcp(token, "tools/call", { name, arguments: args });
      if (r.status !== 200) throw new Error(`HTTP ${r.status} ${JSON.stringify(r.json)}`);
      return r.json.result as { isError?: boolean; structuredContent: Record<string, unknown> };
    },
    outbox: () => (raw.prepare("SELECT type, org_id, data FROM outbox ORDER BY rowid").all() as { type: string; org_id: string; data: string }[]).map((r) => ({ ...r, data: JSON.parse(r.data) as Record<string, unknown> })),
    audit: () => raw.prepare("SELECT action, actor_type, target FROM audit_log ORDER BY rowid").all() as { action: string; actor_type: string; target: string }[],
  };
  return w;
}

/** A checkout as the agent's browser paused it: the placeholder card the provider's protocol asks for, nothing of the card holder's. */
export const PAUSED = { psp: "stripe", request: { url: "https://api.processor.test/v1/tokens", method: "POST" as const, headers: { "content-type": "application/x-www-form-urlencoded" }, body: "card=placeholder" } };

export async function checkout(w: World, url: string, token: string, body: unknown = PAUSED, method: "POST" | "GET" = "POST") {
  const res = await w.app.request(url, { method, headers: { authorization: `Bearer ${token}`, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
