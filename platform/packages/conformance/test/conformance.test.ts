import { describe, expect, it } from "vitest";
import { admetosVerifier, verifyWebhook } from "@admetos/sdk";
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
    expect(results.length).toBe(13);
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
