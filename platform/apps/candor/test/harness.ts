import { ACCOUNTS_EVENT_TYPES, accountsUrn, type EventEnvelope, type OrgClaim } from "@admetos/contracts";
import { mockIssuer, orgClaim, type MockIssuer } from "@admetos/conformance";
import { createEvent } from "@admetos/sdk/events";
import { issuerKeys } from "@admetos/sdk/auth";
import { memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { signWebhook } from "@admetos/sdk/webhooks";
import { readFileSync } from "node:fs";
import { createApp } from "../src/app.js";
import { tokenVerifier } from "../src/auth.js";
import { b64url, generateSigningKey, hmacKey, importSigningKey, importVerifyKey } from "../src/core/crypto.js";
import { parseKeyring } from "../src/kek.js";
import { recordingGuestMailer } from "../src/mailer.js";
import type { GuestKeys } from "../src/viewers.js";
import { CANDOR_AUDIENCE } from "../src/ids.js";
import type { CandorLimits } from "../src/limits.js";
import { secretKey, secretsFor, storeSubscription } from "../src/subscriptions.js";
import { testD1 } from "./d1.js";
import { fakeDrive, type FakeDrive } from "./fake-drive.js";
import { fakeWallet, type FakeWallet } from "./fake-wallet.js";
import type { Drafter } from "../src/drafting.js";
import { CLIENT_ID, fakeAccounts, type FakeAccounts } from "./fake-accounts.js";

export const ORG_A = "org_acme0001";
export const ORG_B = "org_globex01";
export const ADA = "usr_ada00001";
export const BOB = "usr_bob00001";
export const AGENT = { id: "agt_drafter01", name: "Drafter" };

/** Every scope the manifest declares, as a person's sign-in to Candor carries them. */
export const PERSON_SCOPE = "openid profile email org:read events:publish events:subscribe wallet:read wallet:charge drive:app";

export const manifest = JSON.parse(readFileSync(new URL("../admetos-app.json", import.meta.url), "utf8")) as { events: { subscribes: { filter: string; endpoint: string }[] } } & Record<string, unknown>;

/** A fixed 32-byte key for sealing subscription secrets in tests. */
const KEY_B64 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)));

export const webhookSecretOf = (org: string) => `whsec_test_${org}`;

/**
 * Candor wired to fakes: an in-memory D1 migrated from empty, a mock Accounts
 * issuer whose tokens are really signed and really verified (the SDK's
 * verifier over the issuer's JWKS, so `forget` reaches it), and the real
 * subscription store, and Drive in memory (`drive`). Nothing leaves the
 * process.
 */
/** Fixed guest keys: the HMAC key and one KEK. */
export async function guestKeys(): Promise<GuestKeys> {
  const bytes = (seed: number) => b64url(new Uint8Array(Array.from({ length: 32 }, (_, i) => (i * 7 + seed) & 255)));
  return { hmac: await hmacKey(bytes(3)), ring: await parseKeyring(`k1:${bytes(11)}`) };
}

/** Every workspace in the tests starts with $1,000 in its wallet. */
export const TEST_BALANCE = 1_000_000_000;

export async function world(opts: { mcpIssuer?: Pick<import("@admetos/sdk/auth").AdmetosAuthOptions, "issuer" | "jwks">; limiter?: RateLimiter; limits?: CandorLimits; iss?: MockIssuer; drive?: FakeDrive; noGuestKeys?: boolean; wallet?: FakeWallet; drafter?: Drafter; noSignIn?: boolean; clientId?: string } = {}) {
  const { d1, raw } = testD1();
  const iss = opts.iss ?? (await mockIssuer());
  const keys = issuerKeys(iss.issuer, { fetch: iss.jwksFetch });
  // Logout tokens are verified against Candor's OAuth client id at Accounts, as index.ts wires it (CANDOR_CLIENT_ID).
  const verifier = tokenVerifier({ issuer: iss.issuer, jwks: keys, ...opts.mcpIssuer, clientId: opts.clientId ?? CLIENT_ID });
  const key = await secretKey(KEY_B64);
  // `frozenAt` stops the clock at one instant, for a test that must not straddle a minute or a day.
  const clock: { offsetMs: number; frozenAt?: number } = { offsetMs: 0 };
  const now = () => clock.frozenAt ?? Date.now() + clock.offsetMs;
  const drive = opts.drive ?? fakeDrive();
  const wallet = opts.wallet ?? fakeWallet(new Proxy({} as Record<string, number>, { get: () => TEST_BALANCE }));
  const guestKeyset = await guestKeys();
  const mailer = recordingGuestMailer();
  const signing = await generateSigningKey();
  const anchor = { kid: "anc1", key: await importSigningKey(signing.privateJwk) };
  const anchorKeys = new Map([["anc1", await importVerifyKey(signing.publicJwk)]]);
  // Members' browser sign-in against a fake Accounts (test/fake-accounts.ts) that mints with the same issuer.
  const accounts: FakeAccounts = await fakeAccounts(iss);
  const { app } = createApp({
    db: d1,
    verifier,
    webhookSecrets: (org, type) => secretsFor(d1, key, org, type),
    manifest,
    limiter: opts.limiter ?? memoryLimiter({ now }),
    ...(opts.limits ? { limits: opts.limits } : {}),
    drive: drive.port,
    ...(opts.noGuestKeys ? {} : { keys: guestKeyset }),
    mailer,
    anchorKeys,
    publicUrl: "https://candor.sh",
    wallet: wallet.port,
    ...(opts.drafter ? { drafter: opts.drafter } : {}),
    ...(opts.noSignIn ? {} : { signin: await accounts.config() }),
    now,
  });

  /** Make Candor hold the bus's subscriptions in `org`, each with that org's known secret, as the cron would. */
  async function subscribe(org: string) {
    const have = raw.prepare("SELECT count(*) AS n FROM subscriptions WHERE org_id = ?").get(org) as { n: number };
    if (have.n) return;
    for (const [i, s] of manifest.events.subscribes.entries()) await storeSubscription(d1, key, org, { id: `sub_${org}_${i}`, filter: s.filter, secret: webhookSecretOf(org) }, now());
  }

  async function call(method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.request(`https://candor.sh${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }

  /** Deliver an event as the bus does: signed with the secret of the org's subscription. */
  async function deliver(event: EventEnvelope, secret = webhookSecretOf(event.orgid), atSeconds = Math.floor(now() / 1000)) {
    const body = JSON.stringify(event);
    return call("POST", "/v1/webhooks/events", null, body, { "admetos-signature": await signWebhook(secret, body, atSeconds) });
  }

  const personToken = (sub: string, role: "owner" | "admin" | "member" = "admin", org = ORG_A, extra: { scope?: string; membershipVersion?: number; kid?: string } = {}) => {
    const claim: OrgClaim = { ...orgClaim(org, role), ...(extra.membershipVersion ? { membershipVersion: extra.membershipVersion } : {}) };
    return iss.accessToken({ audience: CANDOR_AUDIENCE, sub, org: claim, scope: extra.scope ?? PERSON_SCOPE, ...(extra.kid ? { kid: extra.kid } : {}) });
  };
  const agentToken = (agent = AGENT, org = ORG_A, scope = "drive:app") => iss.agentToken({ audience: CANDOR_AUDIENCE, agent, org, scope });
  const appToken = (appId = "operate", org = ORG_A) => iss.accessToken({ audience: CANDOR_AUDIENCE, clientId: appId, sub: `app:${appId}`, org: { ...orgClaim(org, "admin"), role: "app" }, scope: "drive:app" });

  const rows = (sql: string, ...args: (string | number)[]) => raw.prepare(sql).all(...args) as any[];
  return { app, d1, raw, iss, accounts, key, clock, now, call, deliver, subscribe, personToken, agentToken, appToken, rows, verifier, drive, wallet, keys: guestKeyset, mailer, anchor, anchorKeys };
}

export type World = Awaited<ReturnType<typeof world>>;

/** An Accounts lifecycle event as Accounts publishes it. */
export function accountsEvent(type: string, org: string, subject: string, data: Record<string, unknown>, dataOrg = org): EventEnvelope {
  return createEvent({ source: "adm://accounts", type, subject, orgid: org, actortype: "system", actorid: "accounts", data: { org: dataOrg, ...data } }) as EventEnvelope;
}

export const removed = (org: string, userId: string, membershipVersion?: number) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRemoved, org, accountsUrn("person", userId), { memberId: `mem_${userId}`, userId, role: "member", reason: "removed", by: "usr_admin", ...(membershipVersion ? { membershipVersion } : {}) });
export const roleChanged = (org: string, userId: string, role: string, previousRole: string, membershipVersion?: number) =>
  accountsEvent(ACCOUNTS_EVENT_TYPES.memberRoleChanged, org, accountsUrn("person", userId), { memberId: `mem_${userId}`, userId, role, previousRole, by: "usr_admin", ...(membershipVersion ? { membershipVersion } : {}) });
export const erased = (org: string, userId: string) => accountsEvent(ACCOUNTS_EVENT_TYPES.personErased, org, accountsUrn("person", userId), { userId, by: userId });
export const orgDeleted = (org: string) => accountsEvent(ACCOUNTS_EVENT_TYPES.organizationDeleted, org, accountsUrn("organization", org), { by: "usr_owner" });
export const installationRemoved = (org: string, appId = "candor") => accountsEvent(ACCOUNTS_EVENT_TYPES.installationRemoved, org, accountsUrn("installation", "ins_1"), { appId, installationId: "ins_1", by: "usr_owner" });
export const agentRevoked = (org: string, agentId: string) => accountsEvent(ACCOUNTS_EVENT_TYPES.agentRevoked, org, accountsUrn("agent", agentId), { agentId, by: "usr_operator" });
