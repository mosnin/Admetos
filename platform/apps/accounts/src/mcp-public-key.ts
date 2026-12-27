import { createLocalJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";

// One *public* verification key per issuer instance. A signature verified
// with this hint is provisional until the primary database confirms the
// exact active key in the same snapshot as the subject. No token, claims,
// secret, membership or positive match survives the request.
type Hint = {
  kid: string; x: string; y: string; verify: JWTVerifyGetKey; until: number;
};
const coordinate = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const only = (v: object, keys: string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));

export class SigningKeyChanged extends Error {}

/** One comparison per snapshot. An unrecognized storage format, rotation
 * or a missing row must retry through Better Auth's current publication. */
export class SigningKeyCheck {
  #matched = false;
  constructor(private readonly key: Pick<Hint, "kid" | "x" | "y">) {}
  get kid() { return this.key.kid; }
  get matched() { return this.#matched; }
  check(text: unknown) {
    this.#matched = false;
    let key;
    if (typeof text === "string" && text.length <= 512) {
      try { key = JSON.parse(text); } catch { /* use the live issuer */ }
    }
    if (!key || typeof key !== "object" || !only(key, ["kty", "crv", "x", "y"]) ||
        key.kty !== "EC" || key.crv !== "P-256" || key.x !== this.key.x || key.y !== this.key.y) {
      throw new SigningKeyChanged();
    }
    this.#matched = true;
  }
}

export function signingKeyHint(now: () => number = Date.now) {
  let current: Hint | undefined;
  return {
    remember(keys: JSONWebKeySet, kid: unknown) {
      if (typeof kid !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(kid)) return;
      const matches = keys.keys.filter(k => k.kid === kid);
      const key = matches[0];
      if (matches.length !== 1 || !key || !only(key, ["kid", "alg", "kty", "crv", "x", "y"]) ||
          key.alg !== "ES256" || key.kty !== "EC" || key.crv !== "P-256" ||
          !coordinate(key.x) || !coordinate(key.y)) return;
      const { x, y } = key;
      const verify = createLocalJWKSet({ keys: [{ kid, kty: "EC", alg: "ES256", crv: "P-256", x, y }] });
      current = { kid, x, y, verify, until: now() + 60_000 };
    },
    next() {
      if (!current || current.until <= now()) return;
      const key = current;
      return {
        kid: key.kid, verify: key.verify, check: new SigningKeyCheck(key),
        discard() { if (current === key) current = undefined; },
      };
    },
  };
}
