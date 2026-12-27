import { APP_ROLE, RESEARCH_APP, RESEARCH_AUDIENCE, isAgentToken } from "@admetos/contracts";
import { admetosVerifier, verifyAgentToken, type AdmetosAuthOptions } from "@admetos/sdk/auth";
import { decodeJwt } from "jose";
import type { Principal } from "./app.js";

/** People and apps can use the service or app audience. Only the app audience admits agents. */
export function researchVerifier(opts: Pick<AdmetosAuthOptions, "issuer" | "jwks">) {
  const verifier = admetosVerifier({ ...opts, audience: [RESEARCH_AUDIENCE, RESEARCH_APP] });
  return async (token: string, mcpRequest?: Request): Promise<Principal> => {
    let unverified: Record<string, unknown> = {};
    try {
      unverified = decodeJwt(token);
    } catch {
      throw new Error("not a JWT");
    }
    if (isAgentToken(unverified as { sub?: unknown; org?: { role?: unknown } })) {
      // Agent tokens are minted for one app audience only: research's own.
      const a = await verifyAgentToken(token, { mcpRequest, ...opts, audience: RESEARCH_APP });
      return { org: a.org.id, app: a.app, scopes: a.scope.split(/\s+/).filter(Boolean), kind: "agent", id: a.agent.id, agentId: a.agent.id };
    }
    const claims = await verifier.verifyAccessToken(token, [], mcpRequest);
    const kind = claims.org.role === APP_ROLE ? "app" : "person";
    return { org: claims.org.id, app: claims.app ?? null, scopes: claims.scope.split(/\s+/).filter(Boolean), kind, id: kind === "app" ? (claims.app ?? claims.sub) : claims.sub, agentId: null };
  };
}
