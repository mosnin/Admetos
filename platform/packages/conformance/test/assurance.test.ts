import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, AGENT_HOLD_TYPES } from "@admetos/contracts";
import { admetosVerifier, forgetRetiredKey, issuerKeys } from "@admetos/sdk";
import { assessConformance, runAssurance } from "../src/assurance.js";
import {
  AGENT_TOKEN_RULES, CLIENT_PROFILE_RULES, REACTION_RULES, RULE_IDS, TEST_ORG,
  mockIssuer, runConformance, type AppUnderTest, type CheckResult,
} from "../src/index.js";
import { deskApp, deskManifest } from "./fake-product.js";

describe("stateful-app review", () => {
  it("distinguishes a passing partial suite from evidence for the app", async () => {
    const app = deskApp();
    const partial = await runConformance(app);
    expect(partial.ok).toBe(true);
    const report = assessConformance(app.manifest, partial.results);
    expect(report.readyForReview).toBe(false);
    expect(report.unproven).toContain("token.valid-accepted");
    expect(report.unreported).toContain("token.agent-valid-accepted");
    expect(report.unproven).not.toContain("token.agent-valid-accepted");
    expect(report.failed).toEqual([]);
    expect(report.missingSubscriptions).toEqual([]);
  });

  it("requires one complete result per applicable rule, including all client profiles", () => {
    const m = deskManifest();
    const proof = RULE_IDS.map((id) => ({ id, ok: true }));
    const complete = assessConformance(m, proof);
    expect(complete).toMatchObject({ readyForReview: true, appId: "desk", problems: [] });
    expect(complete.required).toEqual(expect.arrayContaining([...CLIENT_PROFILE_RULES, "policy.compensation-round-trip"]));
    for (const id of complete.required) {
      const skip = proof.filter((r) => r.id !== id);
      expect(assessConformance(m, skip)).toMatchObject({ readyForReview: false, unproven: [id] });
      expect(assessConformance(m, [...skip, { id, ok: true, notApplicable: "local reason" }])).toMatchObject({
        readyForReview: false, unproven: [id], notApplicable: [id],
      });
    }
    const required = complete.required.map((id) => ({ id, ok: true }));
    expect(assessConformance(m, required, { alsoRequire: REACTION_RULES }).unproven).toEqual([...REACTION_RULES]);
    const failed = assessConformance(m, [...required, { id: REACTION_RULES[0], ok: false, detail: "private" }]);
    expect(failed).toMatchObject({ readyForReview: false, failed: [REACTION_RULES[0]] });
    expect(JSON.stringify(failed)).not.toContain("private");
  });

  it("does not print free text or accept contradictory, duplicate, unknown or malformed evidence", () => {
    const m = deskManifest();
    const id = "manifest.valid";
    for (const row of [
      { id, ok: "true" }, { id, ok: false, notApplicable: "private" }, { id, ok: true, detail: "private" },
      { id, ok: true, notApplicable: "" }, { id: "private", ok: true }, null, Object.create({ id, ok: true }),
    ]) {
      const r = assessConformance(m, [row as CheckResult]);
      expect(r.readyForReview).toBe(false);
      expect(r.problems.length).toBeGreaterThan(0);
      expect(JSON.stringify(r)).not.toContain("private");
    }
    expect(assessConformance(m, [{ id, ok: true }, { id, ok: true }]).problems).toEqual(["duplicate_rule"]);
    expect(assessConformance(m, [], { alsoRequire: ["not.a.rule"] }).problems).toEqual(["unknown_requirement", "invalid_evidence"]);
    expect(assessConformance({}, RULE_IDS.map((id) => ({ id, ok: true })))).toMatchObject({
      appId: null, readyForReview: false, problems: ["invalid_manifest"],
    });
  });

  it("requires different evidence when agents participate, even if every received check passed", () => {
    const m = deskManifest();
    const manifest = { ...m, auth: { ...m.auth, agents: { scopes: ["events:publish"] } } };
    const report = assessConformance(manifest, [{ id: "manifest.valid", ok: true }]);
    expect(report.appId).toBe("desk");
    expect(report.unproven).toEqual(expect.arrayContaining([
      ...AGENT_TOKEN_RULES, "registry.holds-honoured", "lifecycle.agent-revoked-ends-access",
    ]));
    expect(report.missingSubscriptions).toEqual([AGENT_HOLD_TYPES.held, AGENT_HOLD_TYPES.released]);
    const proof = report.required.map((id) => ({ id, ok: true }));
    expect(assessConformance(manifest, proof).readyForReview).toBe(false);
    const needs = assessConformance({ ...manifest, events: { ...manifest.events, subscribes: [] } }, proof);
    expect(needs.missingSubscriptions).toEqual(expect.arrayContaining([
      ACCOUNTS_EVENT_TYPES.agentRevoked, ACCOUNTS_EVENT_TYPES.memberRemoved, ACCOUNTS_EVENT_TYPES.signingKeyRetired,
    ]));
  });

  it("runs the issuer, token gate, desk handlers, real revocation and client checks together", async () => {
    const issuer = await mockIssuer();
    const desk = deskApp();
    const keys = issuerKeys(issuer.issuer, { fetch: issuer.jwksFetch });
    const verifier = admetosVerifier({ issuer: issuer.issuer, audience: "desk", jwks: keys });
    await desk.members!.seed({
      org: TEST_ORG.id, userId: "usr_test0001", role: "admin", givenName: "Test", familyName: "Member",
      name: "Test Member", email: "member@desk.example",
    });
    const app: AppUnderTest = {
      ...desk,
      requiredScopes: ["events:publish"],
      async acceptsToken(token) {
        try {
          const claims = await verifier.verifyAccessToken(token, ["events:publish"]);
          return await desk.sessionLive!(claims.org.id, claims.sub);
        } catch { return false; }
      },
      async receiveWebhook(body, headers) {
        const status = await desk.receiveWebhook!(body, headers);
        if (status >= 200 && status < 300) forgetRetiredKey(JSON.parse(body), verifier);
        return status;
      },
    };
    const report = await runAssurance(app, { issuer, alsoRequire: REACTION_RULES });
    expect(report).toMatchObject({ readyForReview: true, failed: [], unproven: [], problems: [] });
    expect(report.passed).toEqual(expect.arrayContaining([...CLIENT_PROFILE_RULES, "token.retired-kid-refused"]));
  });
});
