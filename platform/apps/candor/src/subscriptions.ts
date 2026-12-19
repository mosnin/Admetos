import { matchesFilter } from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { iso } from "./ids.js";

const log = createLogger("candor");

/**
 * Candor's bus subscriptions (ADR 0078 decision 15): one per filter the
 * manifest declares, per workspace, made through `POST /v1/subscriptions`
 * while ADR 0013 is proposed. The bus returns each signing secret once;
 * Candor keeps it sealed with AES-256-GCM under SUBSCRIPTION_SECRET_KEY,
 * additional data `<org>/<subscription id>`, so a sealed secret cannot be
 * moved to another row. A delivery names no subscription, so it is verified
 * against the secrets of the envelope's org whose filter matches its type.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The sealing key from its base64 form (32 bytes). Throws when it is not one. */
export async function secretKey(base64: string): Promise<CryptoKey> {
  const raw = unb64(base64);
  if (raw.length !== 32) throw new Error("SUBSCRIPTION_SECRET_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const aad = (org: string, subscriptionId: string) => enc.encode(`${org}/${subscriptionId}`);

/** `v1:` + base64(12-byte IV ‖ ciphertext). */
export async function sealSecret(key: CryptoKey, secret: string, org: string, subscriptionId: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(org, subscriptionId) }, key, enc.encode(secret)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return `v1:${b64(out)}`;
}

export async function unsealSecret(key: CryptoKey, sealed: string, org: string, subscriptionId: string): Promise<string> {
  if (!sealed.startsWith("v1:")) throw new Error("unknown seal");
  const raw = unb64(sealed.slice(3));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: aad(org, subscriptionId) }, key, raw.slice(12));
  return dec.decode(pt);
}

export async function storeSubscription(db: D1Database, key: CryptoKey, org: string, sub: { id: string; filter: string; secret: string }, now: number): Promise<void> {
  await db
    .prepare("INSERT INTO subscriptions (org_id, subscription_id, filter, sealed_secret, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(org, sub.id, sub.filter, await sealSecret(key, sub.secret, org, sub.id), iso(now))
    .run();
}

/** The secrets a delivery of `type` into `org` may be signed with. */
export async function secretsFor(db: D1Database, key: CryptoKey, org: string, type: string): Promise<string[]> {
  const { results } = await db.prepare("SELECT subscription_id, filter, sealed_secret FROM subscriptions WHERE org_id = ?").bind(org).all<{ subscription_id: string; filter: string; sealed_secret: string }>();
  const out: string[] = [];
  for (const r of results) {
    if (!matchesFilter(r.filter, type)) continue;
    try {
      out.push(await unsealSecret(key, r.sealed_secret, org, r.subscription_id));
    } catch (err) {
      log.error("a subscription secret did not unseal", { orgId: org, subscriptionId: r.subscription_id, ...errorFields(err) });
    }
  }
  return out;
}

/** The bus's subscription API, as Candor's machine token for one workspace calls it. */
export interface SubscriptionClient {
  create(org: string, filter: string, endpoint: string): Promise<{ id: string; secret: string }>;
}

/**
 * Make the subscriptions a workspace is missing: every workspace Candor has
 * a member in and that has not ended. At most `limit` creations a run; a
 * failure is logged and retried on the next run.
 */
export async function ensureSubscriptions(
  db: D1Database,
  opts: { client: SubscriptionClient; key: CryptoKey; subscribes: { filter: string; endpoint: string }[]; now: number; limit?: number },
): Promise<number> {
  const { results: orgs } = await db
    .prepare("SELECT DISTINCT m.org_id FROM members m WHERE NOT EXISTS (SELECT 1 FROM ended_orgs e WHERE e.org_id = m.org_id) ORDER BY m.org_id")
    .all<{ org_id: string }>();
  let made = 0;
  const limit = opts.limit ?? 50;
  for (const { org_id: org } of orgs) {
    const { results } = await db.prepare("SELECT filter FROM subscriptions WHERE org_id = ?").bind(org).all<{ filter: string }>();
    const have = new Set(results.map((r) => r.filter));
    for (const s of opts.subscribes) {
      if (have.has(s.filter)) continue;
      if (made >= limit) return made;
      try {
        const sub = await opts.client.create(org, s.filter, s.endpoint);
        await storeSubscription(db, opts.key, org, { id: sub.id, filter: s.filter, secret: sub.secret }, opts.now);
        made++;
      } catch (err) {
        log.error("subscribing failed; the next run retries", { orgId: org, filter: s.filter, ...errorFields(err) });
      }
    }
  }
  return made;
}

/** The bus over HTTP, with a token for the workspace from `tokenFor`. */
export function httpSubscriptionClient(opts: { eventsUrl: string; tokenFor: (org: string) => Promise<string>; fetch: typeof fetch }): SubscriptionClient {
  return {
    async create(org, filter, endpoint) {
      const res = await opts.fetch(`${opts.eventsUrl.replace(/\/$/, "")}/v1/subscriptions`, {
        method: "POST",
        headers: { authorization: `Bearer ${await opts.tokenFor(org)}`, "content-type": "application/json" },
        body: JSON.stringify({ filter, endpoint }),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status !== 201 && res.status !== 200) {
        await res.body?.cancel();
        throw new Error(`the bus answered ${res.status}`);
      }
      const body = (await res.json()) as { id?: unknown; secret?: unknown };
      if (typeof body.id !== "string" || typeof body.secret !== "string") throw new Error("the bus answered without an id and a secret");
      return { id: body.id, secret: body.secret };
    },
  };
}
