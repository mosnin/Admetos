import { pruneMcpCommands, pruneMcpReadRedemptions } from "@admetos/sdk/mcp";
import { ADMETOS_ISSUER, EVENTS_AUDIENCE } from "@admetos/contracts";
import { issuerKeys } from "@admetos/sdk/auth";
import { durableObjectLimiter, memoryLimiter, type RateLimiter } from "@admetos/sdk/ratelimit";
import { flushSpans, tracingFromEnv, type TracingEnv } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, tracedFetch, withTrace } from "@admetos/sdk/trace";
import manifest from "../admetos-app.json" with { type: "json" };
import { createApp } from "./app.js";
import { tokenVerifier, type TokenVerifier } from "./auth.js";
import { DRIVE_TOKEN, httpDrive, unavailableDrive, type DrivePort } from "./drive.js";
import { sweepEvidence } from "./evidence.js";
import { hmacKey, importSigningKey, importVerifyKey } from "./core/crypto.js";
import { candorEvent, LOG_EVENT_TYPES } from "./events.js";
import { sweepGrants } from "./grants.js";
import { parseKeyring, rewrapViewers } from "./kek.js";
import { anchorLog, orgsToAnchor } from "./log.js";
import { postmarkGuestMailer, type GuestMailer } from "./mailer.js";
import { drainMeter, httpWallet, recordTrustPageDays, type WalletPort } from "./meter.js";
import { enqueue } from "./outbox.js";
import type { GuestKeys } from "./viewers.js";
import { DEFAULT_CANDOR_LIMITS, candorLimits, type CandorLimits } from "./limits.js";
import { appTokens, drainOutbox, httpBusPublisher, pruneOutbox } from "./outbox.js";
import { pruneExpired, pruneRetained } from "./retention.js";
import type { SignInConfig } from "./signin.js";
import { ensureSubscriptions, httpSubscriptionClient, secretKey, secretsFor } from "./subscriptions.js";

export { RateLimitCounter } from "@admetos/sdk/ratelimit";

const log = createLogger("candor");
const outbound = tracedFetch((i, init) => fetch(i, init));

/**
 * Composition root: the only place that reads the environment. Candor has no
 * R2 binding (ADR 0078 decision 4). Without Candor's client credentials the
 * cron publishes nothing and makes no subscriptions; without the
 * subscription key no delivery verifies. Neither falls back to a fake.
 */
export interface Env extends TracingEnv {
  DB: D1Database;
  ISSUER: string;
  PUBLIC_URL: string;
  EVENTS_URL?: string;
  BILLING_URL?: string;
  DRIVE_URL?: string;
  CANDOR_CLIENT_ID?: string;
  CANDOR_CLIENT_SECRET?: string;
  SUBSCRIPTION_SECRET_KEY?: string;
  RATE_LIMITER?: DurableObjectNamespace;
  RATE_LIMITS?: string;
  /** `<id>:<base64url 32 bytes>[,...]`, first current: wraps viewers' data keys (ADR 0078 decision 5). */
  CANDOR_KEK?: string;
  /** base64url, at least 32 bytes: keyed hashes of addresses, network addresses, codes, sessions and pseudonyms. */
  CANDOR_HMAC_KEY?: string;
  /** A private P-256 JWK with `kid`: signs the disclosure log's anchors. */
  CANDOR_ANCHOR_KEY?: string;
  /** Optional JSON array of public P-256 JWKs with `kid`, for anchors signed by earlier keys. */
  CANDOR_ANCHOR_VERIFY_KEYS?: string;
  /** Postmark server token and sender for guests' codes and notices (decision 9). */
  POSTMARK_TOKEN?: string;
  MAIL_FROM?: string;
}

/** Anchors are signed at most this often, when the head moved. */
const ANCHOR_EVERY_MS = 5 * 60_000;

let verifier: { id: string; v: TokenVerifier } | undefined;
/** Access tokens at Candor's audience; back-channel logout tokens at Candor's OAuth client id, the one sign-in uses. */
function verifierFor(env: Env): TokenVerifier {
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  const clientId = env.CANDOR_CLIENT_ID || undefined;
  const id = `${issuer}|${clientId ?? ""}`;
  if (verifier?.id !== id) verifier = { id, v: tokenVerifier({ issuer, ...(clientId ? { clientId } : {}) }) };
  return verifier.v;
}

let keyCache: { raw: string; key: Promise<CryptoKey> } | undefined;
function subscriptionKey(env: Env): Promise<CryptoKey> | null {
  if (!env.SUBSCRIPTION_SECRET_KEY) return null;
  if (keyCache?.raw !== env.SUBSCRIPTION_SECRET_KEY) keyCache = { raw: env.SUBSCRIPTION_SECRET_KEY, key: secretKey(env.SUBSCRIPTION_SECRET_KEY) };
  return keyCache.key;
}

let limiting: { raw: string | undefined; bound: boolean; limiter: RateLimiter; limits: CandorLimits } | undefined;
function limitingFor(env: Env) {
  if (!limiting || limiting.raw !== env.RATE_LIMITS || limiting.bound !== Boolean(env.RATE_LIMITER)) {
    let limits = DEFAULT_CANDOR_LIMITS;
    try {
      limits = candorLimits(env.RATE_LIMITS);
    } catch (err) {
      log.error("RATE_LIMITS is malformed; using the defaults", errorFields(err));
    }
    limiting = { raw: env.RATE_LIMITS, bound: Boolean(env.RATE_LIMITER), limiter: env.RATE_LIMITER ? durableObjectLimiter(env.RATE_LIMITER) : memoryLimiter(), limits };
  }
  return limiting;
}

let tokenCache: { id: string; mint: ReturnType<typeof appTokens> } | undefined;
function tokensFor(env: Env) {
  if (!env.CANDOR_CLIENT_ID || !env.CANDOR_CLIENT_SECRET) return null;
  const id = `${env.ISSUER}|${env.CANDOR_CLIENT_ID}|${env.CANDOR_CLIENT_SECRET}`;
  if (tokenCache?.id !== id) tokenCache = { id, mint: appTokens({ issuer: env.ISSUER || ADMETOS_ISSUER, clientId: env.CANDOR_CLIENT_ID, clientSecret: env.CANDOR_CLIENT_SECRET, fetch: outbound }) };
  return tokenCache.mint;
}

/** The workspace wallet, with Candor's `wallet:charge` machine token; absent without Candor's client or billing's URL. */
function walletFor(env: Env): WalletPort | undefined {
  const tokens = tokensFor(env);
  if (!tokens || !env.BILLING_URL) return undefined;
  return httpWallet({ billingUrl: env.BILLING_URL, tokenFor: (org, audience, scopes) => tokens(org, audience, scopes), fetch: outbound });
}

/** Candor's app space in Drive, with its `drive:app` machine token; absent without Candor's client or Drive's URL. */
function driveFor(env: Env): DrivePort | undefined {
  const tokens = tokensFor(env);
  if (!tokens || !env.DRIVE_URL) return undefined;
  return httpDrive({ baseUrl: env.DRIVE_URL, tokenFor: (org) => tokens(org, DRIVE_TOKEN.audience, DRIVE_TOKEN.scopes), fetch: outbound });
}

interface Secrets {
  keys?: GuestKeys;
  /** CANDOR_HMAC_KEY alone: members' sign-in signs its flow cookie and derives CSRF tokens with it. */
  hmac?: CryptoKey;
  anchor?: { kid: string; key: CryptoKey };
  anchorKeys: Map<string, CryptoKey>;
  mailer?: GuestMailer;
}
let secretsCache: { id: string; value: Promise<Secrets> } | undefined;

/** Guests' keys, the anchor key and the mailer, from Doppler's secrets. A malformed secret is logged and left out: the portal then takes no requests. */
function loadSecrets(env: Env): Promise<Secrets> {
  const id = [env.CANDOR_KEK, env.CANDOR_HMAC_KEY, env.CANDOR_ANCHOR_KEY, env.CANDOR_ANCHOR_VERIFY_KEYS, env.POSTMARK_TOKEN, env.MAIL_FROM].map((v) => v ?? "").join("|");
  if (secretsCache?.id === id) return secretsCache.value;
  const value = (async (): Promise<Secrets> => {
    const out: Secrets = { anchorKeys: new Map() };
    try {
      if (env.CANDOR_HMAC_KEY) out.hmac = await hmacKey(env.CANDOR_HMAC_KEY);
      if (env.CANDOR_KEK && out.hmac) out.keys = { hmac: out.hmac, ring: await parseKeyring(env.CANDOR_KEK) };
    } catch (err) {
      log.error("CANDOR_KEK or CANDOR_HMAC_KEY is malformed; the portal takes no requests and members cannot sign in", errorFields(err));
    }
    try {
      if (env.CANDOR_ANCHOR_KEY) {
        const jwk = JSON.parse(env.CANDOR_ANCHOR_KEY) as JsonWebKey & { kid?: string };
        if (!jwk.kid) throw new Error("the anchor key has no kid");
        out.anchor = { kid: jwk.kid, key: await importSigningKey(jwk) };
        out.anchorKeys.set(jwk.kid, await importVerifyKey(jwk));
      }
      for (const jwk of env.CANDOR_ANCHOR_VERIFY_KEYS ? (JSON.parse(env.CANDOR_ANCHOR_VERIFY_KEYS) as (JsonWebKey & { kid?: string })[]) : []) {
        if (jwk.kid && !out.anchorKeys.has(jwk.kid)) out.anchorKeys.set(jwk.kid, await importVerifyKey(jwk));
      }
    } catch (err) {
      log.error("an anchor key is malformed; anchors are not signed", errorFields(err));
    }
    if (env.POSTMARK_TOKEN && env.MAIL_FROM) out.mailer = postmarkGuestMailer({ token: env.POSTMARK_TOKEN, from: env.MAIL_FROM, fetch: outbound });
    return out;
  })();
  secretsCache = { id, value };
  return value;
}

let idKeys: { issuer: string; keys: ReturnType<typeof issuerKeys> } | undefined;
/**
 * Members' sign-in: Candor's client at Accounts and the HMAC key. Without either, `/auth/login` says sign-in is
 * not set up; nothing falls back to a fake. ID tokens are checked against the issuer's published keys.
 */
function signinFor(env: Env, secrets: Secrets): SignInConfig | undefined {
  if (!env.CANDOR_CLIENT_ID || !env.CANDOR_CLIENT_SECRET || !secrets.hmac) return undefined;
  const issuer = env.ISSUER || ADMETOS_ISSUER;
  if (idKeys?.issuer !== issuer) idKeys = { issuer, keys: issuerKeys(issuer, { fetch: outbound }) };
  return { issuer, clientId: env.CANDOR_CLIENT_ID, clientSecret: env.CANDOR_CLIENT_SECRET, key: secrets.hmac, idTokenKeys: idKeys.keys, fetch: outbound };
}

const handle = withTrace("candor", async (request: Request, env: Env, ctx: ExecutionContext) => {
  const { limiter, limits } = limitingFor(env);
  const drive = driveFor(env);
  const wallet = walletFor(env);
  const secrets = await loadSecrets(env);
  const signin = signinFor(env, secrets);
  // No drafter is wired: LLM drafting needs a drafting agent Govern vouches for (ADR 0078 "Owner steps"), so an
  // opted-in workspace that asks for it is answered service_unavailable and the matcher still drafts.
  const { app } = createApp({
    db: env.DB,
    verifier: verifierFor(env),
    webhookSecrets: async (org, type) => {
      const key = subscriptionKey(env);
      return key ? secretsFor(env.DB, await key, org, type) : [];
    },
    manifest,
    limiter,
    limits,
    ...(drive ? { drive } : {}),
    ...(wallet ? { wallet } : {}),
    ...(secrets.keys ? { keys: secrets.keys } : {}),
    ...(secrets.mailer ? { mailer: secrets.mailer } : {}),
    anchorKeys: secrets.anchorKeys,
    publicUrl: env.PUBLIC_URL,
    ...(signin ? { signin } : {}),
  });
  return app.fetch(request, env, ctx);
});

/**
 * Every minute: prune what expired or passed retention; notice evidence nearing or past its dates; end grants
 * past their date and delete their watermarked copies; report quiet disclosures; anchor moved log heads;
 * re-wrap viewers' keys onto the current KEK; record the day's trust page charge and send waiting charges; then
 * drain the outbox and make missing subscriptions. Everything
 * before the drain needs only D1 (and Drive for copies): its events wait in the outbox if the bus is down.
 */
function scheduled(env: Env): Promise<void> {
  return inTrace(
    "candor",
    async () => {
      // One indexed batch per ledger. Failed cleanup leaves domain work available.
      await pruneMcpCommands(env.DB).catch(() => log.warn("MCP command cleanup failed", { event: "mcp.retention_failed" }));
      await pruneMcpReadRedemptions(env.DB).catch(() => log.warn("MCP ticket cleanup failed", { event: "mcp.ticket_retention_failed" }));
      const now = Date.now();
      await pruneExpired(env.DB, now);
      // Validity needs nothing but D1: the events wait in the outbox if the bus cannot be reached.
      const retained = await pruneRetained(env.DB, now);
      if (retained.log || retained.ndas || retained.disclosures) log.info("retention", retained);
      const swept = await sweepEvidence(env.DB, now);
      if (swept.expiring || swept.expired) log.info("evidence validity", swept);
      const grants = await sweepGrants(env.DB, driveFor(env) ?? unavailableDrive, now);
      if (grants.expired || grants.requestsExpired || grants.renditionsDeleted || grants.disclosed) log.info("grants", grants);
      const secrets = await loadSecrets(env);
      if (secrets.anchor) {
        const signer = secrets.anchor;
        for (const org of await orgsToAnchor(env.DB, now, ANCHOR_EVERY_MS)) {
          await anchorLog(env.DB, org, signer, now, (a) => {
            const e = candorEvent({ type: LOG_EVENT_TYPES.anchored, org, key: `${org}:${a.seq}`, data: { seq: a.seq, headHash: a.headHash, sig: a.sig, kid: a.kid } });
            return { eventId: e.id, statement: enqueue(env.DB, e, now) };
          });
        }
      }
      if (secrets.keys) {
        const moved = await rewrapViewers(env.DB, secrets.keys.ring);
        if (moved.rewrapped || moved.failed) log.info("re-wrapped viewers' keys", moved);
      }
      // Money: one charge per workspace and day with a published page; charges billing did not answer are sent again.
      await recordTrustPageDays(env.DB, now);
      const wallet = walletFor(env);
      if (wallet) {
        const billed = await drainMeter(env.DB, wallet, now);
        if (billed.sent || billed.refused) log.info("charges", billed);
      }
      const tokens = tokensFor(env);
      if (!tokens || !env.EVENTS_URL) return;
      const bus = httpBusPublisher({ eventsUrl: env.EVENTS_URL, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:publish"]), fetch: outbound });
      const sent = await drainOutbox(env.DB, bus, now);
      if (sent) log.info("published events", { events: sent });
      await pruneOutbox(env.DB, now);
      const key = subscriptionKey(env);
      if (key) {
        const client = httpSubscriptionClient({ eventsUrl: env.EVENTS_URL, tokenFor: (org) => tokens(org, EVENTS_AUDIENCE, ["events:subscribe"]), fetch: outbound });
        const made = await ensureSubscriptions(env.DB, { client, key: await key, subscribes: manifest.events.subscribes, now });
        if (made) log.info("made subscriptions", { subscriptions: made });
      }
    },
    undefined,
    { name: "candor.scheduled" },
  );
}

export default {
  fetch(request, env, ctx) {
    tracingFromEnv(env);
    return handle(request, env, ctx);
  },
  scheduled(_controller, env) {
    tracingFromEnv(env);
    return scheduled(env).finally(flushSpans);
  },
} satisfies ExportedHandler<Env>;
