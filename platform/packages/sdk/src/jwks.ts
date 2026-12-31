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
// Keep the refusal on the resolver instance, including when a host supplies a
// plain JOSE resolver with no eviction hook. It can then expire with the host.
const retirements = new WeakMap<JWTVerifyGetKey, Retirements>();

class Retirements {
  readonly kids = new Set<string>();
  exhausted = false;

  check(kid?: string): void {
    if (!keyId(kid) || this.exhausted || this.kids.has(kid)) throw new errors.JWKSNoMatchingKey();
  }

  add(kid: string): boolean {
    if (!keyId(kid)) throw new TypeError("Invalid key id");
    if (this.exhausted || this.kids.has(kid)) return false;
    if (this.kids.size >= FORGOTTEN_MAX) this.exhausted = true;
    else this.kids.add(kid);
    return true;
  }
}

/** Recheck after signature verification, even if retirement happened during resolution. */
export function assertKeyActive(keys: JWTVerifyGetKey, kid?: string): void {
  retirements.get(keys)?.check(kid);
}

// TypeScript accepts an async function where a void callback is expected.
// An outstanding eviction cannot be acknowledged as a completed retirement.
function requireSynchronous(result: unknown): void {
  if (result && (typeof result === "object" || typeof result === "function") &&
      "then" in result && typeof result.then === "function") {
    void Promise.resolve(result).catch(() => {});
    throw new TypeError("Signing key cache eviction must be synchronous");
  }
}

// An SDK-owned resolver already records the refusal before dropping its cache.
// For an injected function, commit the refusal before calling any host hook.
const managed = new WeakSet<JWTVerifyGetKey>();
export function retireVerifierKey(keys: JWTVerifyGetKey, kid: string): void {
  if (!managed.has(keys)) {
    const state = retirements.get(keys) ?? new Retirements();
    state.add(kid);
    retirements.set(keys, state);
  }
  if ("forget" in keys && typeof keys.forget === "function") requireSynchronous(keys.forget(kid));
}

export interface IssuerKeys extends JWTVerifyGetKey {
  /** Refuse `kid` from now on and drop the cached set, so the next verification refetches it. */
  forget(kid: string): void;
}

// The issuer or the host chooses the trust source. Only a bounded identifier
// may select a key within it. Reject token-directed key material before the
// application's resolver (which might otherwise try to interpret it) runs.
const unsupportedHeaders = ["crit", "jku", "jwk", "x5u", "x5c"] as const;
const privateParameters = ["d", "k", "p", "q", "dp", "dq", "qi", "oth"] as const;
export function verificationKeys(keys: JWTVerifyGetKey): JWTVerifyGetKey {
  return (header, token) => {
    if ((header.kid !== undefined && !keyId(header.kid)) || unsupportedHeaders.some(k => Object.hasOwn(header, k))) {
      throw new errors.JWKSNoMatchingKey();
    }
    assertKeyActive(keys, header.kid);
    return keys(header, token);
  };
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
              privateParameters.some(k => Object.hasOwn(key, k))) throw new errors.JWKSInvalid();
          seen.add(key.kid);
        }
        return Response.json({ keys: data.keys });
      },
    });
  let current = remote();
  const state = new Retirements();
  const keys: JWTVerifyGetKey = async (header, token) => {
    const kid = header.kid;
    state.check(kid);
    const key = await current(header, token);
    state.check(kid);
    return key;
  };
  retirements.set(keys, state);
  managed.add(keys);
  return Object.assign(keys, {
    forget(kid: string) {
      if (state.add(kid)) current = remote();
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
  // A default-issuer event can be the first request in a fresh Worker. Create
  // its state now, without contacting the issuer. At capacity it is already
  // impossible to start a new default verifier.
  if (!shared.has(ADMETOS_ISSUER) && shared.size < sharedLimit) sharedIssuerKeys();
  for (const keys of shared.values()) keys.forget(kid);
  let failed = false;
  for (const target of targets) {
    try {
      requireSynchronous(target.forget(kid));
    } catch {
      failed = true;
    }
  }
  // One faulty cache eviction must never prevent the remaining notifications.
  if (failed) throw new Error("Signing key retirement did not reach all targets");
  return kid;
}
