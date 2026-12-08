import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, AppManifest } from "@admetos/contracts";
import { admetosVerifier, appAudience, createEvent, forgetRetiredKey, issuerKeys, link, objectEvent, verifyAgentToken, verifyWebhook } from "@admetos/sdk";
import { expandNotApplicable, grantedScopes, mockIssuer, objectEventProblems, RETIRING_KID, runConformance, TOKEN_RULES, type AppUnderTest, type MockIssuer } from "../src/index.js";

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
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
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
    expect(results.length).toBe(16);
    expect(results.map((r) => r.id)).toContain("token.agent-refused-for-people");
  });

  it("fails an app without agents that lets an agent token through", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    // Checks the signature and audience but not who the token is for.
    const naive = (t: string) => v.verifyAccessToken(t).then(() => true, (e: Error) => /agent token/.test(e.message));
    const { results } = await runConformance({ manifest, acceptsToken: naive }, { issuer: iss });
    expect(results.find((r) => r.id === "token.agent-refused-for-people")?.ok).toBe(false);
  });

  it("checks both sides for an app that declares agent scopes", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    const agents = { ...manifest, auth: { ...manifest.auth, scopes: ["openid", "org:read", "events:subscribe"], agents: { scopes: ["org:read"] } } };
    const { results } = await runConformance(
      {
        manifest: agents,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsPersonToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsAgentToken: (t) => verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks }).then(() => true, () => false),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      },
      { issuer: iss },
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(["token.agent-refused-for-people", "token.agent-valid-accepted", "token.agent-person-token-refused"]));
  });

  it("on one endpoint for people and agents, counts only an agent as an accepted agent token", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    const agents = { ...manifest, auth: { ...manifest.auth, scopes: ["openid", "org:read", "events:subscribe"], agents: { scopes: ["org:read"] } } };
    // The shared endpoint: an agent token, else a person token, else nobody.
    const principal = async (t: string) => {
      if (await verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks }).then(() => true, () => false)) return "agent" as const;
      return v.verifyAccessToken(t).then(() => "person" as const, () => null);
    };
    const run = (acceptsAgentToken: (t: string) => Promise<boolean | "agent" | "person" | null>) =>
      runConformance(
        { manifest: agents, acceptsToken: async (t) => (await principal(t)) !== null, acceptsPersonToken: async (t) => (await principal(t)) === "person", acceptsAgentToken, receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400) },
        { issuer: iss },
      );
    const { results } = await run(principal);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(["token.agent-valid-accepted", "token.agent-person-token-refused"]));
    // "The endpoint answered" is not "an agent was authenticated".
    const answered = await run(async (t) => (await principal(t)) !== null);
    expect(answered.results.filter((r) => !r.ok).map((r) => r.id)).toEqual(["token.agent-person-token-refused"]);
  });

  it("checks that an app with an MCP endpoint refuses the gateway's own token", async () => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    const withMcp = { ...manifest, mcp: { url: "https://demo.example/mcp" } };
    const run = (acceptsToken: (t: string) => Promise<boolean>) =>
      runConformance({ manifest: withMcp, acceptsToken, receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400) }, { issuer: iss });
    const strict = await run((t) => v.verifyAccessToken(t).then(() => true, () => false));
    expect(strict.results.find((r) => r.id === "mcp.gateway-token-refused")).toEqual({ id: "mcp.gateway-token-refused", ok: true });
    // An app that also trusts the gateway's audience fails.
    const loose = admetosVerifier({ audience: [appAudience("demo"), "urn:admetos:mcp"], clientId: "demo", jwks: iss.jwks });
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

describe("scopes", () => {
  // An app whose protected call needs context:read, for people and for agents.
  const scoped = {
    ...manifest,
    auth: { ...manifest.auth, scopes: ["openid", "profile", "context:read", "context:write", "events:subscribe"], agents: { scopes: ["context:read", "context:write"] } },
  };
  const app = async (enforce: boolean, over: Partial<AppUnderTest> = {}) => {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    const needs = enforce ? (["context:read"] as const) : [];
    const accepts = (p: Promise<unknown>) => p.then(() => true, () => false);
    const { results } = await runConformance(
      {
        manifest: scoped,
        acceptsToken: (t) => accepts(v.verifyAccessToken(t, [...needs])),
        acceptsPersonToken: (t) => accepts(v.verifyAccessToken(t, [...needs])),
        acceptsAgentToken: (t) => accepts(verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks, needs: [...needs] })),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
        requiredScopes: ["context:read"],
        requiredAgentScopes: ["context:read"],
        ...over,
      },
      { issuer: iss },
    );
    return results;
  };

  it("mints the tokens it expects accepted with the scopes the manifest declares", async () => {
    expect(grantedScopes(AppManifest.parse(scoped))).toEqual({ person: scoped.auth.scopes, agent: ["context:read", "context:write"] });
    expect(grantedScopes(AppManifest.parse(manifest)).agent).toEqual(["events:subscribe"]);
    const results = await app(true);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(["token.valid-accepted", "token.agent-valid-accepted", "token.missing-scope-refused", "token.agent-missing-scope-refused"]));
  });

  it("fails an app that does not enforce the scopes it names", async () => {
    const failed = (await app(false)).filter((r) => !r.ok);
    expect(failed.map((r) => r.id)).toEqual(["token.missing-scope-refused", "token.agent-missing-scope-refused"]);
    expect(failed[0]?.detail).toBe("a token granting openid profile context:write events:subscribe and none of context:read was accepted; enforce the call's scopes");
  });

  it("refuses required scopes no token can carry", async () => {
    const results = await app(true, { requiredScopes: ["wallet:charge"], requiredAgentScopes: ["openid"] });
    expect(results.find((r) => r.id === "token.missing-scope-refused")?.detail).toBe("wallet:charge not in auth.scopes, so no token Accounts mints for this app grants it");
    expect(results.find((r) => r.id === "token.agent-missing-scope-refused")?.detail).toMatch(/^openid not in auth.agents.scopes/);
  });

  it("gives the hostile tokens the app's scopes, so checking scopes alone is not enough", async () => {
    // Reads the scope claim and nothing else: no signature, audience, issuer or expiry check.
    const scopeOnly = async (t: string) => (JSON.parse(atob(t.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).scope as string).split(" ").includes("context:read");
    const failed = (await app(true, { acceptsToken: scopeOnly, acceptsPersonToken: scopeOnly })).filter((r) => !r.ok).map((r) => r.id);
    expect(failed).toEqual(expect.arrayContaining(["token.expired-refused", "token.wrong-audience-refused", "token.wrong-issuer-refused", "token.unsigned-refused", "token.id-token-refused", "token.agent-refused-for-people"]));
    expect(failed).not.toContain("token.valid-accepted");
  });
});

describe("shared model", () => {
  const withObjects = {
    ...manifest,
    auth: { redirectUris: manifest.auth.redirectUris, scopes: ["openid", "events:subscribe", "events:publish"] },
    events: { ...manifest.events, publishes: [{ type: "com.admetos.demo.task.created" }] },
    objects: [{ kind: "task", is: "work", url: "https://demo.example/t/{id}" }],
  };
  const task = (over: Partial<Parameters<typeof objectEvent>[0]> = {}) =>
    objectEvent({
      app: "demo",
      kind: "task",
      id: "t1",
      verb: "created",
      orgid: "org_workspace01",
      actor: { type: "user", id: "usr_12345678" },
      object: { is: "work", title: "Follow up", state: "open" },
      links: [link("from", "urn:admetos:podium:action_item:a1", { is: "work" })],
      ...over,
    });

  it("passes declared objects and events that name their record", async () => {
    const { ok, results } = await runConformance({ manifest: withObjects, objectEvents: async () => [task()] });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.map((r) => r.id)).toEqual(["manifest.valid", "objects.urls-on-app-hosts", "objects.events-name-their-record"]);
  });

  it("fails objects on another host as a manifest problem", async () => {
    const { ok, results } = await runConformance({ manifest: { ...withObjects, objects: [{ kind: "task", is: "work", url: "https://evil.example/t/{id}" }] } });
    expect(ok).toBe(false);
    expect(results[0]?.detail).toMatch(/objects.task/);
  });

  it("says exactly what is wrong with an event about a record", () => {
    const m = AppManifest.parse(withObjects);
    expect(objectEventProblems(m, task())).toEqual([]);
    const plain = createEvent({ source: "adm://demo", type: "com.admetos.demo.task.created", orgid: "org_workspace01", actortype: "system", actorid: "demo", subject: "t1" });
    expect(objectEventProblems(m, plain)).toEqual(["subject is not an object urn (urn:admetos:<app>:<kind>:<id>)"]);
    expect(objectEventProblems(m, { ...task(), subject: "urn:admetos:operate:task:t1" }).join()).toMatch(/not a record of demo/);
    expect(objectEventProblems(m, task({ kind: "project" })).join()).toMatch(/not in events.publishes.*kind project is not declared/);
    expect(objectEventProblems(m, task({ object: { is: "document", title: "x" } })).join()).toMatch(/declared work/);
    expect(objectEventProblems(m, { ...task(), data: { links: [{ rel: "likes", urn: "urn:admetos:podium:call:c1" }] } }).join()).toMatch(/data.links/);
    expect(objectEventProblems(m, { ...task(), orgid: undefined }).join()).toMatch(/orgid/);
  });

  it("runs the event check through the adapter", async () => {
    const { ok, results } = await runConformance({ manifest: withObjects, objectEvents: async () => [task(), task({ object: { is: "document", title: "x" } })] });
    expect(ok).toBe(false);
    expect(results.find((r) => r.id === "objects.events-name-their-record")?.detail).toMatch(/^events\[1\]: data.object is document/);
  });
});

describe("token.retired-kid-refused", () => {
  const RETIRED = ACCOUNTS_EVENT_TYPES.signingKeyRetired;
  const secret = "whsec_test";
  const subscribed = { ...manifest, events: { subscribes: [...manifest.events.subscribes, { filter: RETIRED, endpoint: "https://demo.example/hooks" }] } };

  /**
   * An app that verifies offline with a key set over the issuer's JWKS, cached as in production, and hands
   * `signing_key.retired` to `forgetRetiredKey`. `ignores`: acknowledges the event and does nothing.
   * `refusesAll`: stops accepting any token. `localSet`: verifies with a fixed key set that cannot forget.
   */
  async function app(iss: MockIssuer, flaw?: "ignores" | "refusesAll" | "localSet"): Promise<AppUnderTest> {
    const v = admetosVerifier({ issuer: iss.issuer, audience: appAudience("demo"), clientId: "demo", jwks: flaw === "localSet" ? iss.jwks : issuerKeys(iss.issuer, { fetch: iss.jwksFetch }) });
    let closed = false;
    return {
      manifest: subscribed,
      webhookSecret: secret,
      acceptsToken: async (t) => !closed && (await v.verifyAccessToken(t).then(() => true, () => false)),
      async receiveWebhook(body, h) {
        if (!(await verifyWebhook(secret, body, h["admetos-signature"]).then(() => true, () => false))) return 401;
        const event = JSON.parse(body) as { type: string; data?: unknown };
        if (flaw === "refusesAll" && event.type === RETIRED) closed = true;
        else if (flaw !== "ignores") forgetRetiredKey(event, v);
        return 200;
      },
      receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
    };
  }
  const result = async (subject: AppUnderTest, iss: MockIssuer) => (await runConformance(subject, { issuer: iss })).results.find((r) => r.id === "token.retired-kid-refused");

  it("passes an app whose handler makes its verifier refuse the retired kid, and only that kid", async () => {
    const iss = await mockIssuer();
    const { ok, results } = await runConformance(await app(iss), { issuer: iss });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.find((r) => r.id === "token.retired-kid-refused")).toEqual({ id: "token.retired-kid-refused", ok: true });
    expect(TOKEN_RULES).toContain("token.retired-kid-refused");
    // The issuer still publishes the retired key: only the app's handling refuses it.
    expect(iss.publicJwks.keys.map((k) => k.kid)).toEqual(["conformance", RETIRING_KID]);
  });

  it("fails an app that acknowledges the event and keeps accepting the kid", async () => {
    const iss = await mockIssuer();
    const r = await result(await app(iss, "ignores"), iss);
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain(`a token signed with the retired ${RETIRING_KID} was still accepted`);
  });

  it("fails an app whose verifier cannot forget a kid, though its handler calls forgetRetiredKey", async () => {
    const iss = await mockIssuer();
    expect((await result(await app(iss, "localSet"), iss))?.detail).toContain("still accepted");
  });

  it("fails an app that refuses every token once a key is retired", async () => {
    const iss = await mockIssuer();
    const r = await result(await app(iss, "refusesAll"), iss);
    expect(r?.ok).toBe(false);
    expect(r?.detail).toBe(`a token signed with the issuer's other key was refused after ${RETIRING_KID} was retired; refuse the retired kid alone`);
  });

  it("says so when the verifier refused the kid before the event, as one reused across runs would", async () => {
    const iss = await mockIssuer();
    const subject = await app(iss);
    expect((await result(subject, iss))?.ok).toBe(true);
    expect((await result(subject, iss))?.detail).toMatch(/^a valid token signed with conformance-retiring, a key the issuer publishes, was refused before signing_key.retired arrived/);
  });

  it("does not apply to an app that does not subscribe to the event, or that takes no Admetos tokens", async () => {
    const iss = await mockIssuer();
    const notSubscribed = { ...(await app(iss)), manifest, notApplicable: {} };
    expect(await result(notSubscribed, iss)).toEqual({ id: "token.retired-kid-refused", ok: true, notApplicable: `the manifest does not subscribe to ${RETIRED}` });
    // Subscribed, but verifying no tokens offline: it fails unaccounted for, and is n/a through TOKEN_RULES with its reason.
    const { acceptsToken: _, ...tokenless } = await app(iss);
    expect(await result({ ...tokenless, notApplicable: {} }, iss)).toMatchObject({ ok: false, detail: expect.stringContaining("skipped: no acceptsToken adapter") });
    expect(await result({ ...tokenless, notApplicable: { TOKEN_RULES: "verifies no Admetos tokens" } }, iss)).toEqual({ id: "token.retired-kid-refused", ok: true, notApplicable: "verifies no Admetos tokens" });
    expect(expandNotApplicable({ TOKEN_RULES: "none" })["token.retired-kid-refused"]).toBe("none");
    // An app that verifies tokens and subscribes cannot wave it off.
    expect((await result({ ...(await app(iss)), notApplicable: { "token.retired-kid-refused": "no" } }, iss))?.ok).toBe(false);
  });
});
