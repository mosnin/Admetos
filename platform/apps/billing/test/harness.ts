import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { BILLING_AUDIENCE, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier } from "@admetos/sdk/auth";
import { createApp } from "../src/app.js";
import type { CardProvider } from "../src/card.js";
import { mockFacilitator, type Facilitator, type X402Config } from "../src/x402.js";
import { billingProduct, type BillingMcpOptions } from "../src/mcp.js";
import { DEFAULT_BILLING_LIMITS, type BillingLimits } from "../src/limits.js";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { testD1 } from "./d1.js";

export const ISS = "https://accounts.admetos.org";
export const ORG_A = "org_aaaaaaaa";
export const ORG_B = "org_bbbbbbbb";
export const PAY_TO = "0x1111111111111111111111111111111111111111";
export const AGENT = "agt_0123456789abcdef";
export const AGENT_2 = "agt_fedcba9876543210";

const keyPair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }] });

function org(id: string, role: OrgClaim["role"]): OrgClaim {
  return { id, slug: id === ORG_A ? "acme" : "globex", name: id === ORG_A ? "Acme" : "Globex", role };
}

/** A token as Accounts issues it. A machine token by default: role `app`, sub = client id. */
export async function token(opts: {
  app?: string | null;
  orgId?: string;
  role?: OrgClaim["role"];
  scope?: string;
  aud?: string;
  sub?: string;
  agent?: boolean;
}) {
  const app = opts.app === null ? undefined : (opts.app ?? "operate");
  const role = opts.role ?? "app";
  const claims: Record<string, unknown> = {
    client_id: `cl_${app ?? "none"}`,
    ...(app ? { app } : {}),
    scope: opts.scope ?? "wallet:read wallet:charge",
    org: org(opts.orgId ?? ORG_A, role),
  };
  if (opts.agent) claims.agent = { id: AGENT, name: "Scout" };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISS)
    .setAudience(opts.aud ?? BILLING_AUDIENCE)
    .setSubject(opts.sub ?? (opts.agent ? `agent:${AGENT}` : role === "app" ? `cl_${app}` : "usr_tester01"))
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(keyPair.privateKey);
}

export const X402: X402Config = {
  network: "base-sepolia",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  assetSymbol: "USDC",
  assetDecimals: 6,
  payTo: PAY_TO,
  facilitatorUrl: null,
  allowMock: true,
  publicUrl: "https://billing.admetos.org",
};

export const OPERATOR = "usr_operator01";

export function harness(
  opts: { mcpIssuer?: Pick<BillingMcpOptions, "issuer" | "jwks">; x402?: X402Config | null; facilitator?: Facilitator | null; card?: CardProvider | null; importApps?: string[]; operators?: string[]; limiter?: RateLimiter; limits?: BillingLimits } = {},
) {
  const { d1, raw } = testD1();
  const state = { clock: Date.UTC(2026, 11, 7, 12, 0, 0) };
  const verifier = admetosVerifier({ issuer: ISS, audience: BILLING_AUDIENCE, jwks });
  const x402 = opts.x402 === undefined ? X402 : opts.x402;
  const limiter = opts.limiter ?? memoryLimiter({ now: () => state.clock });
  const app = createApp({
    mcp: opts.mcpIssuer && billingProduct({ ...opts.mcpIssuer, db: d1, limiter, limits: opts.limits ?? DEFAULT_BILLING_LIMITS, now: () => state.clock }),
    db: d1,
    verify: (t) => verifier.verifyAccessToken(t),
    x402,
    facilitator: opts.facilitator === undefined ? (x402 ? mockFacilitator() : null) : opts.facilitator,
    card: opts.card ?? null,
    importApps: opts.importApps ?? ["operate", "scalar"],
    operators: opts.operators ?? [OPERATOR],
    limiter,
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

  /** Fund a workspace through the migration path (the quickest real credit). */
  let legacy = 0;
  async function fund(orgId: string, credits: number, app = "operate") {
    const t = await token({ app, orgId });
    const r = await call("POST", "/v1/imports", t, { idempotencyKey: `seed-${++legacy}`, legacyWalletId: `legacy-${orgId}-${legacy}`, micros: credits * 1000 });
    if (r.status !== 201) throw new Error(`fund failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r;
  }

  /** Every ledger invariant, checked straight against the tables. */
  function invariants(orgId: string) {
    const w = raw.prepare("SELECT balance_micros, held_micros FROM wallets WHERE org_id = ?").get(orgId) as { balance_micros: number; held_micros: number } | undefined;
    const lines = raw.prepare("SELECT * FROM ledger WHERE org_id = ? ORDER BY seq").all(orgId) as any[];
    let balance = 0;
    let held = 0;
    for (const l of lines) {
      balance += l.amount_micros;
      held += l.held_delta_micros;
      if (l.balance_after !== balance || l.held_after !== held) throw new Error(`running totals broken at ${l.id}`);
      if (held < 0 || balance - held < 0) throw new Error(`overdrawn at ${l.id}`);
    }
    const openHeld = (raw.prepare("SELECT COALESCE(SUM(amount_micros - captured_micros), 0) AS h FROM holds WHERE org_id = ? AND state = 'open'").get(orgId) as { h: number }).h;
    return { balance, held, cachedBalance: w?.balance_micros ?? 0, cachedHeld: w?.held_micros ?? 0, openHeld, lines: lines.length };
  }

  return { app, d1, raw, state, call, fund, invariants };
}

/** An x402 `exact` payment payload as an x402 client builds it, base64-encoded. */
export function xPayment(challenge: any, overrides: { value?: string; to?: string; nonce?: string; network?: string; validBefore?: string } = {}) {
  const req = challenge.accepts[0];
  const payload = {
    x402Version: 1,
    scheme: "exact",
    network: overrides.network ?? req.network,
    payload: {
      signature: "0x" + "ab".repeat(65),
      authorization: {
        from: "0x2222222222222222222222222222222222222222",
        to: overrides.to ?? req.payTo,
        value: overrides.value ?? req.maxAmountRequired,
        validAfter: "0",
        validBefore: overrides.validBefore ?? String(Math.floor(Date.UTC(2026, 11, 7, 13) / 1000)),
        nonce: overrides.nonce ?? "0x" + crypto.randomUUID().replace(/-/g, "").padEnd(64, "0"),
      },
    },
  };
  return btoa(JSON.stringify(payload));
}

export function intentPath(challenge: any): string {
  return new URL(challenge.accepts[0].resource).pathname;
}
