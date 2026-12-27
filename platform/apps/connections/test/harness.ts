import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { CONNECTIONS_APP, CONNECTIONS_AUDIENCE, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { fakeConnectionsProvider } from "@admetos/conformance";
import { createApp } from "../src/app.js";
import { connectionsManifest } from "../src/manifest.js";
import { forgetSchemas } from "../src/mcp.js";
import type { Core } from "../src/service.js";
import type { DirectDeps } from "../src/direct.js";
import { memoryWallet } from "../src/wallet.js";
import { testD1 } from "./d1.js";

export const ISS = "https://accounts.admetos.org";
export const ORG_A = "org_aaaaaaaa";
export const ORG_B = "org_bbbbbbbb";
export const ALICE = "usr_alice0001";
export const BOB = "usr_bob00001";
export const ADMIN = "usr_admin0001";
export const AGENT = "agt_0123456789abcdef";
export const CALLBACK = "https://accounts.admetos.org/orgs/acme/connections/return";

const keyPair = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }] });

function org(id: string, role: OrgClaim["role"]): OrgClaim {
  return { id, slug: id === ORG_A ? "acme" : "globex", name: id === ORG_A ? "Acme" : "Globex", role };
}

async function sign(claims: Record<string, unknown>, sub: string, aud: string, ttl = "5m") {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "at+jwt" })
    .setIssuer(ISS)
    .setAudience(aud)
    .setSubject(sub)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(keyPair.privateKey);
}

/** A product's machine token at the connections audience. */
export function productToken(opts: { app?: string; orgId?: string; scope?: string } = {}) {
  const app = opts.app ?? "podium";
  return sign({ client_id: `cl_${app}`, app, scope: opts.scope ?? "connections:read connections:use", org: org(opts.orgId ?? ORG_A, "app") }, `cl_${app}`, CONNECTIONS_AUDIENCE);
}

/** A person's token from a product, at the connections audience. */
export function productPersonToken(opts: { app?: string; user?: string; orgId?: string } = {}) {
  const app = opts.app ?? "podium";
  return sign({ client_id: `cl_${app}`, app, scope: "connections:read connections:use", org: org(opts.orgId ?? ORG_A, "member") }, opts.user ?? ALICE, CONNECTIONS_AUDIENCE);
}

/** Accounts' own management token for a person in an org. */
export function manageToken(opts: { user?: string; role?: "owner" | "admin" | "member"; orgId?: string; app?: string; scope?: string } = {}) {
  return sign({ client_id: "accounts", app: opts.app ?? "accounts", scope: opts.scope ?? "connections:manage", org: org(opts.orgId ?? ORG_A, opts.role ?? "member") }, opts.user ?? ALICE, CONNECTIONS_AUDIENCE);
}

export function lifecycleToken(opts: { orgId?: string; scope?: string; app?: string } = {}) {
  return sign({ client_id: "accounts", app: opts.app ?? "accounts", scope: opts.scope ?? "connections:lifecycle", org: org(opts.orgId ?? ORG_A, "app") }, "accounts", CONNECTIONS_AUDIENCE);
}

/** A person's token at the connections app's own audience, as the gateway's exchange issues it. */
export function gatewayPersonToken(opts: { user?: string; orgId?: string; scope?: string } = {}) {
  return sign({ client_id: "cl_mcp", app: "mcp", scope: opts.scope ?? "connections:read connections:use", org: org(opts.orgId ?? ORG_A, "member") }, opts.user ?? ALICE, appAudience(CONNECTIONS_APP));
}

export function agentToken(opts: { agent?: string; orgId?: string; aud?: string } = {}) {
  const id = opts.agent ?? AGENT;
  return sign({ client_id: "cl_govern", app: "govern", scope: "connections:read connections:use", org: org(opts.orgId ?? ORG_A, "agent"), agent: { id, name: "Scout" } }, `agent:${id}`, opts.aud ?? appAudience(CONNECTIONS_APP));
}

export function harness(opts: { mcpIssuer?: Pick<import("@admetos/sdk/auth").AdmetosAuthOptions, "issuer" | "jwks">; provider?: boolean; wallet?: boolean; balances?: Record<string, number>; direct?: DirectDeps; webhooks?: { github?: string; vercel?: string; cloudflareKey?: string } } = {}) {
  forgetSchemas();
  const { d1, raw } = testD1();
  const provider = fakeConnectionsProvider();
  const wallet = memoryWallet(opts.balances ?? { [ORG_A]: 1_000 });
  const state = { clock: Date.UTC(2026, 11, 8, 12, 0, 0) };
  const core: Core = { db: d1, provider: opts.provider === false ? null : provider, wallet: opts.wallet === false ? null : wallet, ...(opts.direct ? { direct: opts.direct } : {}), now: () => state.clock };
  const service = admetosVerifier({ issuer: ISS, audience: CONNECTIONS_AUDIENCE, jwks });
  const person = admetosVerifier({ issuer: ISS, audience: appAudience(CONNECTIONS_APP), jwks, ...opts.mcpIssuer });
  const app = createApp({
    core,
    verify: (t) => service.verifyAccessToken(t),
    verifyPerson: (t, mcpRequest) => person.verifyAccessToken(t, [], mcpRequest),
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: ISS, audience: appAudience(CONNECTIONS_APP), jwks, ...opts.mcpIssuer }),
    manifest: connectionsManifest("https://connections.admetos.org"),
    publicUrl: "https://connections.admetos.org",
    // On the test's clock, so a slow run cannot refill a bucket mid-test.
    limiter: memoryLimiter({ now: () => state.clock }),
    ...(opts.webhooks ? { webhooks: opts.webhooks } : {}),
  });

  async function call(method: string, path: string, token: string | Promise<string> | null, body?: unknown, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extra };
    if (token) headers.authorization = `Bearer ${await token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(path, { method, headers, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json };
  }

  let rpcId = 0;
  const rpc = (token: string | Promise<string>, method: string, params: Record<string, unknown> = {}) => call("POST", "/mcp", token, { jsonrpc: "2.0", id: ++rpcId, method, params });

  /** Connect a toolkit through the management API and finish it at the fake provider. */
  async function connected(toolkit: string, owner: "person" | "org", who: { user?: string; role?: "owner" | "admin" | "member"; orgId?: string } = {}) {
    const r = await call("POST", "/v1/manage/connections", manageToken({ ...who, role: who.role ?? (owner === "org" ? "admin" : "member") }), { toolkit, owner, callbackUrl: CALLBACK });
    if (r.status !== 201) throw new Error(`connect: ${r.status} ${JSON.stringify(r.json)}`);
    const account = [...provider.accounts.values()].at(-1)!;
    provider.complete(account.id);
    await call("POST", `/v1/manage/connections/${r.json.connection.id}/refresh`, manageToken({ ...who, role: who.role ?? (owner === "org" ? "admin" : "member") }));
    return r.json.connection.id as string;
  }

  return { app, core, d1, raw, provider, wallet, state, call, rpc, connected };
}
