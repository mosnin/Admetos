import { describe, expect, it } from "vitest";
import { ACCOUNTS_EVENT_TYPES, AppManifest } from "@admetos/contracts";
import { admetosVerifier, appAudience, createEvent, forgetRetiredKey, issuerKeys, link, objectEvent, verifyAgentToken, verifyWebhook } from "@admetos/sdk";
import {
  ENDING_ORGS,
  expandNotApplicable,
  grantedScopes,
  holdsAgents,
  holdsSessions,
  LIFECYCLE_RULES,
  mockIssuer,
  objectEventProblems,
  RETIRING_KID,
  REVOKED_AGENT,
  HELD_AGENT,
  runConformance,
  TEST_AGENT,
  TOKEN_RULES,
  type AppUnderTest,
  type MockIssuer,
} from "../src/index.js";
import { withEnding, type EndingFlaws, type EndingOptions } from "./ending-access.js";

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
      withEnding({
        manifest,
        webhookSecret: secret,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        receiveWebhook: (body, h) => verifyWebhook(secret, body, h["admetos-signature"]).then(() => 200, () => 401),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      }),
      { issuer: iss },
    );
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.length).toBe(21);
    expect(results.map((r) => r.id)).toContain("token.agent-refused-for-people");
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(["lifecycle.org-end-declared", "lifecycle.organization-deleted-ends-access", "lifecycle.installation-removed-ends-access", "lifecycle.other-app-removal-ignored"]));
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
      withEnding({
        manifest: agents,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsPersonToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsAgentToken: (t) => verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks }).then(() => true, () => false),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      }),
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
        withEnding({ manifest: agents, acceptsToken: async (t) => (await principal(t)) !== null, acceptsPersonToken: async (t) => (await principal(t)) === "person", acceptsAgentToken, receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400) }),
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
      withEnding({
        manifest: scoped,
        acceptsToken: (t) => accepts(v.verifyAccessToken(t, [...needs])),
        acceptsPersonToken: (t) => accepts(v.verifyAccessToken(t, [...needs])),
        acceptsAgentToken: (t) => accepts(verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks, needs: [...needs] })),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
        requiredScopes: ["context:read"],
        requiredAgentScopes: ["context:read"],
        ...over,
      }),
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
    const { ok, results } = await runConformance(withEnding({ manifest: withObjects, objectEvents: async () => [task()] }));
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.map((r) => r.id).filter((id) => id.startsWith("objects."))).toEqual(["objects.urls-on-app-hosts", "objects.events-name-their-record"]);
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
   * `refusesAll`: stops accepting any token. Both faults are independent of the key source.
   */
  async function app(iss: MockIssuer, flaw?: "ignores" | "refusesAll", keys: "cached" | "localSet" = "cached"): Promise<AppUnderTest> {
    const v = admetosVerifier({ issuer: iss.issuer, audience: appAudience("demo"), clientId: "demo", jwks: keys === "localSet" ? iss.jwks : issuerKeys(iss.issuer, { fetch: iss.jwksFetch }) });
    let closed = false;
    return withEnding({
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
    });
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

  it("refuses only the retired kid even with a fixed resolver, including in another verifier using it", async () => {
    const iss = await mockIssuer();
    expect(await result(await app(iss, undefined, "localSet"), iss)).toEqual({ id: "token.retired-kid-refused", ok: true });
    expect(iss.publicJwks.keys.map((k) => k.kid)).toEqual(["conformance", RETIRING_KID]);
    const again = await result(await app(iss, undefined, "localSet"), iss);
    expect(again?.ok).toBe(false);
    expect(again?.detail).toContain("was refused before signing_key.retired arrived");
  });

  it("still detects a missed retirement with a fixed resolver", async () => {
    const iss = await mockIssuer();
    const r = await result(await app(iss, "ignores", "localSet"), iss);
    expect(r?.ok).toBe(false);
    expect(r?.detail).toContain("still accepted");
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

describe("the end of a workspace's access", () => {
  const ORG_DELETED = ACCOUNTS_EVENT_TYPES.organizationDeleted;
  const REMOVED = ACCOUNTS_EVENT_TYPES.installationRemoved;
  const REVOKED = ACCOUNTS_EVENT_TYPES.agentRevoked;
  const agents = { ...manifest, auth: { ...manifest.auth, scopes: ["openid", "org:read", "events:subscribe"], agents: { scopes: ["org:read"] } } };
  const secret = "whsec_test";

  /** An app that holds sessions, person tokens and agent tokens, verified by the SDK, and ends them as withEnding does. */
  async function keep(opts: EndingOptions = {}, m: object = agents, over: Partial<AppUnderTest> = {}) {
    const iss = await mockIssuer();
    const v = admetosVerifier({ audience: appAudience("demo"), clientId: "demo", jwks: iss.jwks });
    const app = withEnding(
      {
        manifest: m,
        webhookSecret: secret,
        acceptsToken: (t) => v.verifyAccessToken(t).then(() => true, () => false),
        acceptsAgentToken: (t) => verifyAgentToken(t, { audience: appAudience("demo"), jwks: iss.jwks }).then(() => true, () => false),
        receiveWebhook: (body, h) => verifyWebhook(secret, body, h["admetos-signature"]).then(() => 200, () => 401),
        receiveLogout: (t) => v.verifyLogoutToken(t).then(() => 204, () => 400),
      },
      opts,
    );
    return runConformance({ ...app, ...over }, { issuer: iss });
  }
  const lifecycle = <R extends { id: string }>(results: R[]) => results.filter((r) => (LIFECYCLE_RULES as readonly string[]).includes(r.id));
  const failed = (results: { id: string; ok: boolean }[]) => results.filter((r) => !r.ok).map((r) => r.id).sort();
  const find = (results: { id: string }[], id: string) => results.find((r) => r.id === id) as { id: string; ok: boolean; detail?: string; notApplicable?: string } | undefined;

  it("passes an app that ends sessions, person tokens and agent tokens, and runs every org-end rule", async () => {
    const { ok, results } = await keep();
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(lifecycle(results).map((r) => r.id)).toEqual([
      "lifecycle.cross-org-ignored",
      "lifecycle.org-end-declared",
      "lifecycle.agent-revoked-declared",
      "lifecycle.organization-deleted-ends-access",
      "lifecycle.installation-removed-ends-access",
      "lifecycle.other-app-removal-ignored",
      "lifecycle.agent-revoked-ends-access",
    ]);
  });

  it.each([
    [ORG_DELETED, ["lifecycle.org-end-declared"]],
    [REMOVED, ["lifecycle.org-end-declared"]],
    [REVOKED, ["lifecycle.agent-revoked-declared"]],
  ])("fails an app that holds sessions and agents but does not subscribe to %s", async (type, rules) => {
    const { results } = await keep({ omit: [type] });
    expect(failed(results)).toEqual(rules);
    expect(find(results, rules[0]!)?.detail).toContain(type);
  });

  it("says what in the manifest makes each event required", async () => {
    const { results } = await keep({ omit: [ORG_DELETED, REMOVED, REVOKED] });
    expect(find(results, "lifecycle.org-end-declared")?.detail).toBe(
      `the app signs people in with Admetos, so its sessions and tokens in a workspace must end with the workspace or its installation: add ${ORG_DELETED} and ${REMOVED} to events.subscribes and end that workspace's access on each`,
    );
    expect(find(results, "lifecycle.agent-revoked-declared")?.detail).toBe(`the app accepts agent tokens (auth.agents): add ${REVOKED} to events.subscribes and refuse the agent on it`);
  });

  it("takes an object that is an agent as holding agents, and an MCP endpoint alone as not", () => {
    const parsed = (m: object) => AppManifest.parse(m);
    expect(holdsAgents(parsed(agents))).toBe("accepts agent tokens (auth.agents)");
    expect(holdsAgents(parsed({ ...manifest, objects: [{ kind: "bot", is: "agent", url: "https://demo.example/b/{id}" }] }))).toBe("holds agents (objects bot)");
    expect(holdsAgents(parsed({ ...manifest, mcp: { url: "https://demo.example/mcp" } }))).toBeNull();
    expect(holdsSessions(parsed(manifest))).toBe("signs people in with Admetos");
    // The schema requires sign-in today; without it, an MCP endpoint still takes person tokens.
    expect(holdsSessions({ ...parsed(manifest), auth: { ...parsed(manifest).auth, redirectUris: [] }, mcp: { url: "https://demo.example/mcp", tools: [] } })).toBe("takes person tokens on its MCP endpoint");
    expect(holdsSessions({ ...parsed(manifest), auth: { ...parsed(manifest).auth, redirectUris: [] } })).toBeNull();
  });

  it("does not ask for agent.revoked from an app that holds no agents, and says why", async () => {
    const { results } = await keep({}, manifest, { acceptsAgentToken: undefined, notApplicable: {} });
    expect(lifecycle(results).filter((r) => !r.ok)).toEqual([]);
    expect(find(results, "lifecycle.agent-revoked-declared")).toEqual({ id: "lifecycle.agent-revoked-declared", ok: true, notApplicable: "the manifest declares no agents: no auth.agents and no object that is an agent" });
    expect(find(results, "lifecycle.agent-revoked-ends-access")).toEqual({ id: "lifecycle.agent-revoked-ends-access", ok: true, notApplicable: `the manifest does not subscribe to ${REVOKED}` });
  });

  it("asks an app whose agents are objects to declare agent.revoked, and has no token of theirs to refuse", async () => {
    const withAgentObjects = { ...manifest, objects: [{ kind: "bot", is: "agent", url: "https://demo.example/b/{id}" }] };
    const subscribed = { ...withAgentObjects, events: { subscribes: [...manifest.events.subscribes, { filter: REVOKED, endpoint: "https://demo.example/hooks" }] } };
    const missing = await keep({}, withAgentObjects, { acceptsAgentToken: undefined });
    expect(find(missing.results, "lifecycle.agent-revoked-declared")?.detail).toBe(`the app holds agents (objects bot): add ${REVOKED} to events.subscribes and refuse the agent on it`);
    const { results } = await keep({}, subscribed, { acceptsAgentToken: undefined, notApplicable: {} });
    expect(find(results, "lifecycle.agent-revoked-declared")).toEqual({ id: "lifecycle.agent-revoked-declared", ok: true });
    expect(find(results, "lifecycle.agent-revoked-ends-access")?.notApplicable).toBe("the manifest accepts no agent tokens (auth.agents), so there is no agent token to refuse");
  });

  const cases: [keyof EndingFlaws, string[], RegExp][] = [
    ["ignoresOrgDeleted", ["lifecycle.organization-deleted-ends-access"], /^after organization.deleted, the person's session and their person token and the agent's token in org_conformance_deleted still opened the app/],
    ["ignoresRemoval", ["lifecycle.installation-removed-ends-access"], /^after installation.removed for demo, the person's session and their person token and the agent's token/],
    ["keepsSessions", ["lifecycle.installation-removed-ends-access", "lifecycle.organization-deleted-ends-access"], /^after .*, the person's session in org_conformance_\w+ still opened the app/],
    ["keepsPersonTokens", ["lifecycle.installation-removed-ends-access", "lifecycle.organization-deleted-ends-access"], /, their person token in org_conformance_\w+ still opened the app/],
    ["keepsAgentTokens", ["lifecycle.installation-removed-ends-access", "lifecycle.organization-deleted-ends-access"], /, the agent's token in org_conformance_\w+ still opened the app/],
    ["anyAppRemoval", ["lifecycle.other-app-removal-ignored"], /^installation.removed for conformance-other and demo-legacy was applied as if it were demo's: the person's session and their person token and the agent's token stopped opening the app; the app's state changed; act only when data.appId is demo$/],
    ["prefixAppRemoval", ["lifecycle.other-app-removal-ignored"], /was applied as if it were demo's/],
    ["ignoresRevoke", ["lifecycle.agent-revoked-ends-access"], new RegExp(`^after agent.revoked, ${REVOKED_AGENT.id}'s token was still accepted`)],
    // Stopping the whole org also refuses the held agent, so the holds rule fails with it.
    ["revokesAll", ["lifecycle.agent-revoked-ends-access", "registry.holds-honoured"], new RegExp(`${TEST_AGENT.id}'s token was refused; refuse the revoked agent alone$`)],
    ["ignoresHolds", ["registry.holds-honoured"], new RegExp(`^after agent.held \\(pause\\) for urn:admetos:demo:agent:${HELD_AGENT.id}, ${HELD_AGENT.id}'s token was still accepted`)],
    ["neverReleases", ["registry.holds-honoured"], /^after agent.released \(seq 2\) for a pause the hold put on/],
    ["ignoresHoldSeq", ["registry.holds-honoured"], /delivered after the release with seq 2, paused agt_conformance_held again/],
    ["governLiftsAll", ["lifecycle.agent-revoked-ends-access"], /^Govern reporting agt_conformance_revoked active lifted Accounts' revocation; lift only a block Govern's own status change put on \(ADR 0020\)$/],
  ];
  it.each(cases)("%s fails exactly %j", async (flaw, rules, detail) => {
    const { results } = await keep({ flaws: { [flaw]: true } });
    expect(failed(results)).toEqual([...rules].sort());
    expect(find(results, rules[0]!)?.detail).toMatch(detail);
  });

  it("checks the Govern reactivation only for an app that hears Govern", async () => {
    const { results } = await keep({ flaws: { governLiftsAll: true }, omit: ["com.admetos.govern.agent.status_changed"] });
    expect(find(results, "lifecycle.agent-revoked-ends-access")).toEqual({ id: "lifecycle.agent-revoked-ends-access", ok: true });
  });

  it("ends the workspaces it seeds, not the test org", async () => {
    expect(Object.values(ENDING_ORGS)).toEqual(["org_conformance_deleted", "org_conformance_uninstalled", "org_conformance_otherapp"]);
    // The agent rules run after: TEST_ORG's own agent token still opens the app.
    const { results } = await keep();
    expect(find(results, "token.agent-valid-accepted")?.ok).toBe(true);
  });

  it("says why it cannot check an end when the seeded person was never let in", async () => {
    const { results } = await keep({}, agents, { sessionLive: async () => false });
    expect(find(results, "lifecycle.organization-deleted-ends-access")?.detail).toBe(
      "before organization.deleted arrived, the person's session in org_conformance_deleted did not open the app, so its end cannot be checked: members.seed must sign the person in to the workspace it names, as sign-in does, and sessionLive must see that session",
    );
  });

  it("fails an app that subscribes but supplies no session adapter, naming it", async () => {
    const { results } = await keep({}, agents, { sessionLive: undefined });
    expect(find(results, "lifecycle.organization-deleted-ends-access")?.detail).toBe(`manifest subscribes to ${ORG_DELETED} but no sessionLive adapter was supplied`);
    expect(find(results, "lifecycle.installation-removed-ends-access")?.detail).toBe(`manifest subscribes to ${REMOVED} but no sessionLive adapter was supplied`);
  });

  it("refuses an org-end rule waved off as not applicable", async () => {
    const { results } = await keep({}, agents, { notApplicable: { "lifecycle.org-end-declared": "we keep no sessions" } });
    expect(find(results, "lifecycle.org-end-declared")?.detail).toBe("named not applicable (we keep no sessions), but every adapter it needs is supplied, so it would run: take it out of notApplicable");
  });
});
