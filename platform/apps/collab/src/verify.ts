// Who is calling the collab service, from the bearer token: a person's access token or an agent's token for
// the collab audience. Machine (app) tokens and anything unverifiable answer null, which the Worker turns
// into 401. The principal is built from the verified claims only, never from anything else the client sent.
import { ADMETOS_ISSUER, isAgentToken } from "@admetos/contracts";
import { COLLAB_AUDIENCE, type Principal } from "@admetos/collab";
import { admetosVerifier, verifyAgentToken } from "@admetos/sdk/auth";
import type { JWTVerifyGetKey } from "jose";

export function principalVerifier(opts: { issuer?: string; jwks?: JWTVerifyGetKey } = {}) {
  const issuer = opts.issuer ?? ADMETOS_ISSUER;
  const people = admetosVerifier({ issuer, audience: COLLAB_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
  return async (req: Request): Promise<Principal | null> => {
    const m = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(req.headers.get("authorization") ?? "");
    if (!m) return null;
    const token = m[1]!;
    try {
      const c = await people.verifyAccessToken(token);
      if (isAgentToken(c)) throw new Error("agent");
      const role = c.org.role;
      if (role !== "owner" && role !== "admin" && role !== "member") return null;
      return { orgId: c.org.id, id: c.sub, kind: "person", role, teams: c.org.teams ?? [] };
    } catch {
      try {
        const a = await verifyAgentToken(token, { issuer, audience: COLLAB_AUDIENCE, ...(opts.jwks ? { jwks: opts.jwks } : {}) });
        return { orgId: a.org.id, id: a.agent.id, kind: "agent", name: a.agent.name };
      } catch {
        return null;
      }
    }
  };
}
