import { describe, expect, it } from "vitest";
import { COLLAB_AUDIENCE } from "@admetos/collab";
import { mockIssuer, orgClaim } from "@admetos/conformance";
import { principalVerifier } from "../src/verify.js";

const ORG = "org_acme";
const req = (token?: string) => new Request("https://collab.test/v1/inbox", { headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("principalVerifier", () => {
  it("reads a person, an agent, and refuses app tokens, other audiences and no token", async () => {
    const iss = await mockIssuer();
    const verify = principalVerifier({ issuer: iss.issuer, jwks: iss.jwks });
    const person = await iss.accessToken({ audience: COLLAB_AUDIENCE, sub: "usr_ada", org: orgClaim(ORG, "member"), scope: "openid" });
    expect(await verify(req(person))).toEqual({ orgId: ORG, id: "usr_ada", kind: "person", role: "member", teams: [] });
    const agent = await iss.agentToken({ audience: COLLAB_AUDIENCE, agent: { id: "agt_scout0001", name: "Scout" }, org: ORG, scope: "context:read" });
    expect(await verify(req(agent))).toEqual({ orgId: ORG, id: "agt_scout0001", kind: "agent", name: "Scout" });
    const app = await iss.accessToken({ audience: COLLAB_AUDIENCE, clientId: "operate", sub: "app:operate", org: { ...orgClaim(ORG, "admin"), role: "app" }, scope: "events:publish" });
    expect(await verify(req(app))).toBeNull();
    const elsewhere = await iss.accessToken({ audience: "urn:admetos:billing", sub: "usr_ada", org: orgClaim(ORG, "member"), scope: "openid" });
    expect(await verify(req(elsewhere))).toBeNull();
    expect(await verify(req())).toBeNull();
  });
});
