import { createRemoteJWKSet, customFetch, errors, type JWTVerifyGetKey } from "jose";
import { privateJson } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { isObject } from "./json.js";
import { ACCOUNTS_EVENT_TYPES, ADMETOS_ISSUER, SigningKeyRetiredData } from "@admetos/contracts";

/**
 * The issuer's signing keys, fetched from its JWKS and cached (ADR 0028).
 *
 * A key the issuer stops publishing stays usable here until the cache is
 * refetched, so the cache is short: a set older than two minutes is fetched
 * again before the next verification. A token whose `kid` is not in the set
 * refetches at once, at most every 30 seconds, so a rotation is picked up
 * without waiting. When an operator retires a key because it may be stolen,
 * Accounts publishes `signing_key.retired` to every workspace;
 * `forgetRetiredKey` turns that event into `forget(kid)`, which refuses the
 * kid from then on and drops the cached set.
 */
export const JWKS_CACHE_MAX_AGE_MS = 120_000;
export const JWKS_COOLDOWN_MS = 30_000;
// Keep revocation monotonic. On exhaustion stop trusting the set. Recovery
// requires a new set backed by a reconciled issuer, never FIFO eviction.
const FORGOTTEN_MAX = 4096;
const sharedLimit = 64;
const activeChecks = new WeakMap<JWTVerifyGetKey, (kid?: string) => void>();

/** Recheck after the signature operation. Key resolution itself may predate a retirement. */
export function assertKeyActive(keys: JWTVerifyGetKey, kid?: string): void {
  activeChecks.get(keys)?.(kid);
}

export interface IssuerKeys extends JWTVerifyGetKey {
  /** Refuse `kid` from now on and drop the cached set, so the next verification refetches it. */
  forget(kid: string): void;
}

function keyId(kid: unknown): kid is string {
  return typeof kid === "string" && kid.length > 0 && kid.length <= 128;
}

export function issuerKeys(issuer: string = ADMETOS_ISSUER, opts: { fetch?: typeof fetch } = {}): IssuerKeys {
  const url = new URL(serviceBase(issuer) + "/.well-known/jwks.json");
  const remote = () =>
    createRemoteJWKSet(url, {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      async [customFetch](_url, init) {
        const { status, data } = await privateJson(opts.fetch ?? fetch, url.href, {
          method: "GET", headers: init.headers, signal: init.signal,
        }, 256 * 1024, 5_000);
        if (status !== 200 || !Array.isArray(data.keys) || data.keys.length > 128) throw new errors.JWKSInvalid();
        const seen = new Set<string>();
        for (const key of data.keys) {
          if (!isObject(key) || !keyId(key.kid) || seen.has(key.kid) ||
              Object.hasOwn(key, "d") || Object.hasOwn(key, "k")) throw new errors.JWKSInvalid();
          seen.add(key.kid);
        }
        return Response.json({ keys: data.keys });
      },
    });
  let current = remote();
  const forgotten = new Set<string>();
  let exhausted = false;
  const check = (kid?: string) => {
    if (!keyId(kid) || exhausted || forgotten.has(kid)) throw new errors.JWKSNoMatchingKey();
  };
  const keys: JWTVerifyGetKey = async (header, token) => {
    const kid = header.kid;
    check(kid);
    const key = await current(header, token);
    check(kid);
    return key;
  };
  activeChecks.set(keys, check);
  return Object.assign(keys, {
    forget(kid: string) {
      if (!keyId(kid)) throw new TypeError("Invalid key id");
      if (exhausted || forgotten.has(kid)) return;
      if (forgotten.size >= FORGOTTEN_MAX) exhausted = true;
      else forgotten.add(kid);
      current = remote();
    },
  });
}

/** One key set per issuer for verifiers built without `jwks`, so `forgetRetiredKey` reaches them. */
const shared = new Map<string, IssuerKeys>();
export function sharedIssuerKeys(issuer: string = ADMETOS_ISSUER): IssuerKeys {
  const address = serviceBase(issuer);
  let keys = shared.get(address);
  if (!keys) {
    if (shared.size >= sharedLimit) throw new Error("Issuer capacity exhausted");
    shared.set(address, (keys = issuerKeys(address)));
  }
  return keys;
}

/**
 * Handle `com.admetos.accounts.signing_key.retired`: every verifier built
 * without an injected `jwks`, and each target given (a verifier from
 * `admetosVerifier`, an `issuerKeys` set), refuses the kid at once. Call it
 * with an event already verified as delivered by the bus. Returns the kid, or
 * null for any other event (so it can sit first in an event handler).
 */
export function forgetRetiredKey(
  event: { type: string; data?: unknown },
  ...targets: Array<{ forget(kid: string): void }>
): string | null {
  if (event.type !== ACCOUNTS_EVENT_TYPES.signingKeyRetired) return null;
  const { kid } = SigningKeyRetiredData.parse(event.data);
  for (const keys of shared.values()) keys.forget(kid);
  for (const target of targets) target.forget(kid);
  return kid;
}
