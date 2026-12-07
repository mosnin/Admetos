import { describe, expect, it } from "vitest";
import { admetosVerifier, verifyAgentToken, verifyWebhook } from "@admetos/sdk";
import { mockIssuer, runConformance } from "../src/index.js";

const manifest = {
  manifestVersion: 1,
  id: "demo",
  name: "Demo",
  description: "A demo app.",
  homepage: "https://demo.example",
  publisher: { name: "Demo Co", url: "https://demo.example" },
  auth: { redirectUris: ["https://demo.example/cb"], backchannelLogoutUri: "https://demo.example/logout", scopes: ["openid", "events:subscribe"] },
  events: { subscribes: [{ filter: "com.admetos.operate.*", endpoint: "https://demo.example/hooks" }] },
};

describe("conformance", () => {
  it("passes a correct app built on the SDK", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
    const secret = "whsec_test";
    const { ok, results } = await runConformance(
      {
        manifest,
        webhookSecret: secret,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        receiveWebhook: (body, h) => verifyWebhook(secret, body, h["admetos-signature"]).then(() => 200, () => 401),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      },
      { issuer: iss },
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.length).toBe(14);
    expect(results.map((r) => r.id)).toContain("token.agent-refused-for-people");
  });

  it("fails an app without agents that lets an agent token through", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
    // Checks the signature and audience but not who the token is for.
    const naive = (t: string) => v.verifyAccessToken(t).then(() => true, (e: Error) => /agent token/.test(e.message));
    const { results } = await runConformance({ manifest, acceptsToken: naive }, { issuer: iss });
    expect(results.find((r) => r.id === "token.agent-refused-for-people")?.ok).toBe(false);
  });

  it("checks both sides for an app that declares agent scopes", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
    const agents = { ...manifest, auth: { ...manifest.auth, scopes: ["openid", "org:read", "events:subscribe"], agents: { scopes: ["org:read"] } } };
    const { results } = await runConformance(
      {
        manifest: agents,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsPersonToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsAgentToken: (t) => verifyAgentToken(t, { audience: "demo", jwks: iss.jwks }).then(() => true, () => false),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      },
      { issuer: iss },
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(["token.agent-refused-for-people", "token.agent-valid-accepted", "token.agent-person-token-refused"]));
  });

  it("checks that an app with an MCP endpoint refuses the gateway's own token", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: "demo", jwks: iss.jwks });
    const withMcp = { ...manifest, mcp: { url: "https://demo.example/mcp" } };
    const run = (acceptsToken: (t: string) => Promise<boolean>) =>
      runConformance({ manifest: withMcp, acceptsToken, receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400) }, { issuer: iss });
    const strict = await run((t) => v.verifyAccessToken(t).then(() => true, () => false));
    expect(strict.results.find((r) => r.id === "mcp.gateway-token-refused")).toEqual({ id: "mcp.gateway-token-refused", ok: true });
    // An app that also trusts the gateway's audience fails.
    const loose = admetosVerifier({ audience: ["demo", "urn:admetos:mcp"], jwks: iss.jwks });
    const naive = await run((t) => loose.verifyAccessToken(t).then(() => true, () => false));
    expect(naive.results.find((r) => r.id === "mcp.gateway-token-refused")?.ok).toBe(false);
  });

  it("fails an app that trusts any token", async () => {
    const { ok, results } = await runConformance({ manifest, acceptsToken: async () => true, receiveLogout: async () => 204 });
    expect(ok).toBe(false);
    expect(results.filter((r) => !r.ok).map((r) => r.id)).toContain("token.wrong-audience-refused");
    expect(results.filter((r) => !r.ok).map((r) => r.id)).toContain("token.unsigned-refused");
  });

  it("fails an invalid manifest before running anything else", async () => {
    const { ok, results } = await runConformance({ manifest: { ...manifest, id: "Bad Id" } });
    expect(ok).toBe(false);
    expect(results).toHaveLength(1);
  });
});
