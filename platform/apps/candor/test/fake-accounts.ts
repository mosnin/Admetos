import type { OrgClaim } from "@admetos/contracts";
import { orgClaim, type MockIssuer } from "@admetos/conformance";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { b64url, hmacKey } from "../src/core/crypto.js";
import { CANDOR_AUDIENCE } from "../src/ids.js";
import type { SignInConfig } from "../src/signin.js";

/**
 * A fake Admetos Accounts for members' browser sign-in, built on the conformance kit's mock issuer: the access
 * tokens it hands out are the mock issuer's (so Candor's real SDK verifier checks them), and the ID tokens are
 * signed by a key it publishes next to the issuer's. Its `/oauth2/authorize` is `authorize()`: the test plays
 * the person who signs in and consents, and gets the URL Accounts would send the browser back to. Its token
 * endpoint (`fetch`) does what Accounts does with a code: client_secret_basic, the code once, the same redirect
 * URI, and the PKCE verifier against the S256 challenge. Nothing leaves the process.
 */
/**
 * Candor's OAuth client id at this Accounts: random, as Better Auth generates it, and not the manifest id
 * (`candor`). Sign-in names it, ID tokens and back-channel logout tokens are addressed to it.
 */
export const CLIENT_ID = "qT4vXk9mRz2LpN7wYc3sBd8h";
export const CLIENT_SECRET = "candor-test-secret";
const ID_KID = "accounts-id";

export interface Person {
  sub: string;
  org: string;
  role?: OrgClaim["role"];
  name?: string;
  email?: string;
  sid?: string;
  membershipVersion?: number;
  scope?: string;
}

/** Ways a test makes Accounts (or someone in the middle) misbehave. */
export interface Tamper {
  nonce?: string;
  idSub?: string;
  idOrg?: string;
  idAudience?: string;
  accessAudience?: string;
  accessSub?: string;
  /** Sign the ID token with a key nobody publishes. */
  foreignKey?: boolean;
}

interface Pending {
  person: Person;
  nonce: string;
  challenge: string;
  redirectUri: string;
  used: boolean;
  tamper: Tamper;
}

const sha256url = async (s: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));

export async function fakeAccounts(iss: MockIssuer) {
  const signing = await generateKeyPair("ES256", { extractable: true });
  const foreign = await generateKeyPair("ES256", { extractable: true });
  const idJwk: JWK = { ...(await exportJWK(signing.publicKey)), kid: ID_KID, alg: "ES256", use: "sig" };
  const keys = createLocalJWKSet({ keys: [...iss.publicJwks.keys, idJwk] });
  const pending = new Map<string, Pending>();
  const exchanges: { status: number; error?: string }[] = [];
  let down = false;

  /** The person signs in at Accounts and consents: the URL Accounts redirects the browser to. */
  function authorize(location: string, person: Person, tamper: Tamper = {}): string {
    const u = new URL(location);
    if (u.origin + u.pathname !== `${iss.issuer}/oauth2/authorize`) throw new Error(`not Accounts' authorize endpoint: ${location}`);
    const q = u.searchParams;
    const need = (k: string, v?: string) => {
      const got = q.get(k);
      if (got === null || (v !== undefined && got !== v)) throw new Error(`authorize: ${k} is ${got}`);
      return got;
    };
    need("response_type", "code");
    need("client_id", CLIENT_ID);
    need("code_challenge_method", "S256");
    need("resource", CANDOR_AUDIENCE);
    if (!need("scope").split(" ").includes("openid")) throw new Error("authorize: no openid");
    const redirectUri = need("redirect_uri");
    const code = b64url(crypto.getRandomValues(new Uint8Array(24)));
    pending.set(code, { person, nonce: need("nonce"), challenge: need("code_challenge"), redirectUri, used: false, tamper });
    return `${redirectUri}?${new URLSearchParams({ code, state: need("state") })}`;
  }

  const refuse = (error: string, status = 400) => {
    exchanges.push({ status, error });
    return new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });
  };

  const fetchFn: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (down) throw new TypeError("fetch failed");
    if (url !== `${iss.issuer}/oauth2/token` || init?.method !== "POST") return new Response("not found", { status: 404 });
    const headers = new Headers(init.headers);
    if (headers.get("authorization") !== `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`) return refuse("invalid_client", 401);
    const form = new URLSearchParams(String(init.body));
    if (form.get("grant_type") !== "authorization_code") return refuse("unsupported_grant_type");
    const p = pending.get(form.get("code") ?? "");
    if (!p || p.used) return refuse("invalid_grant");
    p.used = true;
    if (form.get("redirect_uri") !== p.redirectUri) return refuse("invalid_grant");
    if ((await sha256url(form.get("code_verifier") ?? "")) !== p.challenge) return refuse("invalid_grant");
    const t = p.tamper;
    const claim: OrgClaim = { ...orgClaim(p.person.org, p.person.role ?? "admin"), ...(p.person.membershipVersion ? { membershipVersion: p.person.membershipVersion } : {}) };
    const access = await iss.accessToken({ audience: t.accessAudience ?? CANDOR_AUDIENCE, clientId: CLIENT_ID, sub: t.accessSub ?? p.person.sub, org: claim, scope: p.person.scope ?? "openid profile email" });
    const id = await new SignJWT({
      nonce: t.nonce ?? p.nonce,
      ...(p.person.sid !== undefined ? { sid: p.person.sid } : { sid: `sid_${p.person.sub}` }),
      name: p.person.name ?? "Ada Lovelace",
      email: p.person.email ?? "ada@acme.example",
      org: { id: t.idOrg ?? p.person.org, slug: claim.slug, name: claim.name, role: claim.role },
    })
      .setProtectedHeader({ alg: "ES256", kid: ID_KID, typ: "JWT" })
      .setIssuer(iss.issuer)
      .setSubject(t.idSub ?? p.person.sub)
      .setAudience(t.idAudience ?? CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(t.foreignKey ? foreign.privateKey : signing.privateKey);
    exchanges.push({ status: 200 });
    return new Response(JSON.stringify({ access_token: access, id_token: id, token_type: "Bearer", expires_in: 300, scope: p.person.scope ?? "openid profile email" }), { headers: { "content-type": "application/json" } });
  };

  return {
    issuer: iss.issuer,
    keys,
    exchanges,
    authorize,
    fetch: fetchFn,
    setDown(v: boolean) {
      down = v;
    },
    async config(): Promise<SignInConfig> {
      const raw = b64url(new Uint8Array(Array.from({ length: 32 }, (_, i) => (i * 13 + 5) & 255)));
      return { issuer: iss.issuer, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, key: await hmacKey(raw), idTokenKeys: keys, fetch: fetchFn };
    },
  };
}

export type FakeAccounts = Awaited<ReturnType<typeof fakeAccounts>>;
