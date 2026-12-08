import { createRemoteJWKSet, customFetch, errors, type JWTVerifyGetKey } from "jose";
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
/** Retired kids remembered per key set. Retirements are rare; the oldest is dropped past this. */
const FORGOTTEN_MAX = 64;

export interface IssuerKeys extends JWTVerifyGetKey {
  /** Refuse `kid` from now on and drop the cached set, so the next verification refetches it. */
  forget(kid: string): void;
}

export function issuerKeys(issuer: string = ADMETOS_ISSUER, opts: { fetch?: typeof fetch } = {}): IssuerKeys {
  const url = new URL(`${issuer}/.well-known/jwks.json`);
  const remote = () =>
    createRemoteJWKSet(url, {
      cacheMaxAge: JWKS_CACHE_MAX_AGE_MS,
      cooldownDuration: JWKS_COOLDOWN_MS,
      ...(opts.fetch ? { [customFetch]: opts.fetch } : {}),
    });
  let current = remote();
  const forgotten = new Set<string>();
  const keys: JWTVerifyGetKey = (header, token) => {
    if (header.kid !== undefined && forgotten.has(header.kid)) throw new errors.JWKSNoMatchingKey();
    return current(header, token);
  };
  return Object.assign(keys, {
    forget(kid: string) {
      forgotten.delete(kid);
      forgotten.add(kid);
      if (forgotten.size > FORGOTTEN_MAX) forgotten.delete(forgotten.values().next().value as string);
      current = remote();
    },
  });
}

/** One key set per issuer for verifiers built without `jwks`, so `forgetRetiredKey` reaches them. */
const shared = new Map<string, IssuerKeys>();
export function sharedIssuerKeys(issuer: string = ADMETOS_ISSUER): IssuerKeys {
  let keys = shared.get(issuer);
  if (!keys) shared.set(issuer, (keys = issuerKeys(issuer)));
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
