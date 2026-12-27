import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { MESSAGING_APP, MESSAGING_AUDIENCE, type MessagingProvider, type OrgClaim } from "@admetos/contracts";
import { admetosVerifier, appAudience, verifyAgentToken } from "@admetos/sdk/auth";
import { fakeMessagingProvider, FAKE_LINES } from "@admetos/conformance";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { createApp } from "../src/app.js";
import type { InstallFlow } from "../src/installs.js";
import { messagingManifest } from "../src/manifest.js";
import type { Core } from "../src/service.js";
import type { SlackSurfaces } from "../src/slack-surfaces.js";
import { testD1 } from "./d1.js";

export const ISS = "https://accounts.admetos.org";
export const ORG_A = "org_aaaaaaaa";
export const ORG_B = "org_bbbbbbbb";
export const ALICE = "usr_alice0001";
export const BOB = "usr_bob00001";
export const AGENT = "agt_0123456789abcdef";
export const OTHER_AGENT = "agt_fedcba9876543210";
/** Reserved test numbers only. */
export const ALICE_PHONE = "+15550100101";
export const BOB_PHONE = "+15550100102";
export { FAKE_LINES };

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

/** Accounts' own management token for a person in an org. */
export function manageToken(opts: { user?: string; orgId?: string; app?: string; scope?: string; role?: OrgClaim["role"] } = {}) {
  return sign({ client_id: "accounts", app: opts.app ?? "accounts", scope: opts.scope ?? "messaging:manage", org: org(opts.orgId ?? ORG_A, opts.role ?? "member") }, opts.user ?? ALICE, MESSAGING_AUDIENCE);
}

export function lifecycleToken(opts: { orgId?: string; scope?: string; app?: string } = {}) {
  return sign({ client_id: "accounts", app: opts.app ?? "accounts", scope: opts.scope ?? "messaging:lifecycle", org: org(opts.orgId ?? ORG_A, "app") }, "accounts", MESSAGING_AUDIENCE);
}

/** A product's machine token at the messaging audience. */
export function productToken(opts: { app?: string; orgId?: string; scope?: string; role?: OrgClaim["role"] } = {}) {
  const app = opts.app ?? "podium";
  return sign({ client_id: `cl_${app}`, app, scope: opts.scope ?? "messaging:read messaging:send", org: org(opts.orgId ?? ORG_A, opts.role ?? "app") }, `cl_${app}`, MESSAGING_AUDIENCE);
}

export function agentToken(opts: { agent?: string; orgId?: string; scope?: string; name?: string } = {}) {
  const id = opts.agent ?? AGENT;
  return sign(
    { client_id: "cl_govern", app: "govern", scope: opts.scope ?? "messaging:read messaging:send", org: org(opts.orgId ?? ORG_A, "agent"), agent: { id, name: opts.name ?? "Scout" } },
    `agent:${id}`,
    appAudience(MESSAGING_APP),
  );
}

export function gatewayPersonToken(opts: { user?: string; orgId?: string } = {}) {
  return sign({ client_id: "cl_mcp", app: "mcp", scope: "messaging:read messaging:send", org: org(opts.orgId ?? ORG_A, "member") }, opts.user ?? ALICE, appAudience(MESSAGING_APP));
}

export function harness(opts: { mcpIssuer?: Pick<import("@admetos/sdk/auth").AdmetosAuthOptions, "issuer" | "jwks">; provider?: boolean; providers?: (db: D1Database) => MessagingProvider[]; installs?: (db: D1Database) => InstallFlow[]; slack?: (core: Core) => SlackSurfaces; limiter?: RateLimiter } = {}) {
  const { d1, raw } = testD1();
  const provider = fakeMessagingProvider();
  // A Tuesday, 12:00 UTC.
  const state = { clock: Date.UTC(2026, 11, 8, 12, 0, 0) };
  // The agents the agent layer hosts as residents (ADR 0076), as the bus's graph would say.
  const hosted = new Set<string>([AGENT, OTHER_AGENT]);
  const core: Core = { db: d1, providers: opts.providers ? opts.providers(d1) : opts.provider === false ? [] : [provider], now: () => state.clock, accountsUrl: ISS, hosted: async (_org, agent) => hosted.has(agent) };
  const service = admetosVerifier({ issuer: ISS, audience: MESSAGING_AUDIENCE, jwks });
  const person = admetosVerifier({ issuer: ISS, audience: appAudience(MESSAGING_APP), jwks, ...opts.mcpIssuer });
  const app = createApp({
    core,
    verify: (t) => service.verifyAccessToken(t),
    verifyPerson: (t, mcpRequest) => person.verifyAccessToken(t, [], mcpRequest),
    verifyAgent: (t, mcpRequest) => verifyAgentToken(t, { mcpRequest, issuer: ISS, audience: appAudience(MESSAGING_APP), jwks, ...opts.mcpIssuer }),
    manifest: messagingManifest("https://messaging.admetos.org"),
    ...(opts.installs ? { installs: opts.installs(d1) } : {}),
    ...(opts.slack ? { slack: opts.slack(core) } : {}),
    ...(opts.limiter ? { limiter: opts.limiter } : {}),
  });

  async function call(method: string, path: string, token: string | Promise<string> | null, body?: unknown) {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${await token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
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

  let delivery = 0;
  /** A message from an address, through the provider's signed webhook. */
  async function inbound(from: string, text: string, o: { channel?: "imessage" | "sms" | "whatsapp" | "telegram" | "email"; id?: string; senderKind?: "human" | "agent" } = {}) {
    const d = await provider.delivery({ id: o.id ?? `dlv_${++delivery}`, channel: o.channel ?? "imessage", from, text, at: state.clock, ...(o.senderKind ? { senderKind: o.senderKind } : {}) });
    const res = await app.request("/v1/inbound", { method: "POST", headers: d.headers, body: d.body });
    return res.status;
  }

  /** The last code the service texted to an address. */
  function lastCode(address: string): string {
    const texts = provider.textsTo(address);
    const m = /code is ([A-Z0-9]{8})/.exec(texts.at(-1) ?? "");
    if (!m) throw new Error(`no code sent to ${address}: ${JSON.stringify(texts)}`);
    return m[1]!;
  }

  /** Link and verify a handle for a person, both legs. */
  async function linked(user = ALICE, address = ALICE_PHONE, channel: "imessage" | "sms" | "whatsapp" | "email" = "imessage") {
    const add = await call("POST", "/v1/manage/handles", manageToken({ user }), { channel, address });
    if (add.status !== 201) throw new Error(`add: ${add.status} ${JSON.stringify(add.json)}`);
    await inbound(address, add.json.handle.verify.code, { channel });
    const done = await call("POST", `/v1/manage/handles/${add.json.handle.id}/confirm`, manageToken({ user }), { code: lastCode(address) });
    if (done.status !== 200) throw new Error(`confirm: ${done.status} ${JSON.stringify(done.json)}`);
    return done.json.handle.id as string;
  }

  const outbox = () => raw.prepare("SELECT type, subject, data, org_id FROM outbox ORDER BY created_at, rowid").all() as { type: string; subject: string; data: string; org_id: string }[];

  return { app, core, d1, raw, provider, state, call, rpc, inbound, lastCode, linked, outbox, hosted };
}
