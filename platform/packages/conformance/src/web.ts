import { SignJWT, base64url, generateKeyPair } from "jose";
import { AppManifest, OrgClaim } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk/auth";
import type { WebSessionOptions } from "@admetos/sdk/web";
import { fixtureIssuer, TEST_ORG } from "./issuer.js";

export interface WebIdentity {
  subject: string;
  sessionId: string;
  org: OrgClaim;
}

/**
 * In-process browser fixture. Synthetic people and disposable keys only. The
 * test chooses consent. Nothing is sent to Accounts or served on a socket.
 */
export async function webFixture(input: AppManifest, clientId = "fixture." + input.id) {
  const manifest = AppManifest.parse(input);
  const redirectUri = manifest.auth.redirectUris[0]!;
  const logoutUri = manifest.auth.backchannelLogoutUri;
  if (!logoutUri || !/^[A-Za-z0-9._~-]{1,128}$/.test(clientId)) throw new TypeError("Expected a web registration");
  const issuer = "https://accounts.admetos.invalid";
  const audience = appAudience(manifest.id);
  const clientSecret = crypto.randomUUID();
  const keys = await generateKeyPair("ES256", { extractable: true });
  const authority = await fixtureIssuer(issuer, keys);
  const { jwks } = authority;
  const pending = new Map<string, { person: WebIdentity; nonce: string; challenge: string }>();
  const person = { subject: "usr_test0001", sessionId: "session-test-1", org: { ...TEST_ORG } };

  function authorize(location: string, who: WebIdentity = person): string {
    const url = new URL(location);
    const q = url.searchParams;
    const state = q.get("state"), nonce = q.get("nonce"), challenge = q.get("code_challenge");
    if (url.origin + url.pathname !== issuer + "/oauth2/authorize" || !state || !nonce || !challenge ||
        q.get("code_challenge_method") !== "S256" || q.get("redirect_uri") !== redirectUri ||
        q.get("client_id") !== clientId || q.get("scope") !== "openid" || q.get("resource") !== audience ||
        q.get("response_type") !== "code" || pending.size >= 1024) throw new Error("Expected a local openid request");
    const code = crypto.randomUUID();
    pending.set(code, { person: { ...who, org: OrgClaim.parse(who.org) }, nonce, challenge });
    return redirectUri + "?" + new URLSearchParams({ code, iss: issuer, state });
  }

  const sign = (who: WebIdentity, typ: string, aud: string | string[], ttl: number, claims: object) =>
    new SignJWT({ ...claims, sid: who.sessionId })
      .setIssuer(issuer).setSubject(who.subject).setAudience(aud).setIssuedAt().setJti(crypto.randomUUID())
      .setExpirationTime(Math.floor(Date.now() / 1000) + ttl).setProtectedHeader({ alg: "ES256", typ, kid: "conformance" }).sign(keys.privateKey);

  const fetch: typeof globalThis.fetch = async (url, init) => {
    const req = new Request(url, init);
    const bad = () => Response.json({ error: "invalid_grant" }, { status: 400 });
    if (req.url !== issuer + "/oauth2/token" || req.method !== "POST" ||
        req.headers.get("authorization") !== "Basic " + btoa(clientId + ":" + clientSecret)) return bad();
    const body = new URLSearchParams(await req.text());
    const code = body.get("code") ?? "";
    const held = pending.get(code);
    if (!held) return bad();
    pending.delete(code);
    const verifier = new TextEncoder().encode(body.get("code_verifier") ?? "");
    const challenge = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", verifier)));
    if (challenge !== held.challenge || body.get("grant_type") !== "authorization_code" ||
        body.get("redirect_uri") !== redirectUri) return bad();
    const { person: who, nonce } = held;
    return Response.json({
      token_type: "Bearer", expires_in: 900, scope: "openid",
      id_token: await sign(who, "JWT", clientId, 36_000, { nonce, org: who.org }),
      access_token: await sign(who, "at+jwt", [audience, issuer + "/oauth2/userinfo"], 900,
        { client_id: clientId, app: manifest.id, scope: "openid", org: who.org }),
    });
  };

  async function logout(who: WebIdentity = person): Promise<Request> {
    const token = await authority.logoutToken({ audience: clientId, sub: who.subject, sid: who.sessionId });
    return new Request(logoutUri!, { method: "POST", body: new URLSearchParams({ logout_token: token }) });
  }

  const options: Omit<WebSessionOptions, "returnTo" | "store" | "current"> = {
    issuer, jwks, clientId, clientSecret, redirectUri, manifest, fetch,
  };
  return { person, authorize, logout, options, authority };
}
