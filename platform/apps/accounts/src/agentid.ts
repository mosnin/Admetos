import { agentid } from "@agentmail/agentid-better-auth";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { decodeJwt } from "jose";
import { z } from "zod";
import type { Auth } from "./auth.js";

export const AGENTID_ISSUER = "https://auth.agentid.com";

// Initialize only for AgentID requests. Accounts creates an Auth per request,
// so putting discovery in its global plugin list would make every page,
// session check and token exchange depend on an external network call.
async function provider(auth: Auth, origin: string) {
  // AgentMail's helper defaults to registered clients. For their open-client
  // flow the HTTPS origin is the client ID and no secret is sent to /token.
  const config = agentid({ clientId: origin, clientSecret: "", scopes: ["openid", "email"] });
  const plugin = genericOAuth({ config: [{
    ...config, clientSecret: undefined, tokenEndpointAuth: { method: "none" },
  }] });
  const { context } = await plugin.init(await auth.$context as unknown as Parameters<typeof plugin.init>[0]);
  const idp = context.socialProviders.find(p => p.id === config.providerId);
  if (!idp?.idToken || idp.issuer !== AGENTID_ISSUER) throw new Error("AgentID discovery unavailable");
  return idp;
}

export async function agentIdAuthorizeUrl(auth: Auth, origin: string, state: string, verifier: string) {
  const idp = await provider(auth, origin);
  const url = await idp.createAuthorizationURL({
    state, codeVerifier: verifier, redirectURI: origin + "/login/agentid/callback",
  });
  if (url.origin !== AGENTID_ISSUER) throw new Error("Unexpected AgentID authorization endpoint");
  return url.href;
}

export async function agentIdIdentity(auth: Auth, origin: string, code: string, verifier: string) {
  const idp = await provider(auth, origin);
  const tokens = await idp.validateAuthorizationCode({
    code, codeVerifier: verifier, redirectURI: origin + "/login/agentid/callback",
  });
  if (!tokens?.idToken || !tokens.accessToken) return null;
  // Better Auth verifies the ID token against discovery before AgentMail
  // checks the userinfo subject. Only the agent's own verified inbox counts.
  const info = await idp.getUserInfo(tokens);
  if (!info?.user.emailVerified) return null;
  const claims = decodeJwt(tokens.idToken);
  const email = z.email().safeParse(info.user.email);
  if (!claims.sub || !claims.exp || !email.success || claims.email_verified !== true ||
      typeof claims.email !== "string" || claims.email.toLowerCase() !== email.data.toLowerCase()) return null;
  return { sub: claims.sub, email: email.data.toLowerCase() };
}
