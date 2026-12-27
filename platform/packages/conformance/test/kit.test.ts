import { describe, expect, it } from "vitest";
import { EVENTS_AUDIENCE, EventEnvelope, parseUrn } from "@admetos/contracts";
import { appToken, createEvent, TokenRequestError } from "@admetos/sdk";
import { deriveEvent } from "@admetos/sdk/safety";
import { inTrace, tracedFetch } from "@admetos/sdk/trace";
import { authorizationResponseProblems, byCausation, checkMcpClient, CLIENT_PROFILES, bySubject, DELIVERY_TRACEPARENT, expandNotApplicable, FAKE_TOKEN_TTL_SECONDS, formatResults, recordingBus, RULE_GROUPS, RULE_IDS, runConformance, TEST_ORG, untracedRequests, type FakePlatform } from "../src/index.js";
import { deskApp, deskMcpEndpoint, deskWithSubscriptions, type Flaws } from "./fake-product.js";

const NEW_RULES = [
  "webhook.bad-signature-refused",
  "webhook.replay-outside-window-refused",
  "webhook.redelivery-idempotent",
  "webhook.quiet-notice-idempotent",
  "webhook.out-of-order-converges",
  "lifecycle.member-removed-ends-access",
  "lifecycle.role-change-never-widens",
  "lifecycle.role-change-out-of-order",
  "lifecycle.team-footing-out-of-order",
  "lifecycle.person-erased-replaces-names",
  "lifecycle.cross-org-ignored",
  "lifecycle.org-end-declared",
  "lifecycle.organization-deleted-ends-access",
  "lifecycle.installation-removed-ends-access",
  "lifecycle.other-app-removal-ignored",
  "events.idempotency-key-stable",
  "events.cause-carried",
  "events.hop-not-lowered",
  "trace.outbound-traceparent",
  "trace.inbound-continued",
  "trace.self-initiated-traceparent",
  "policy.tools-declared",
  "policy.irreversible-declared",
  "policy.spend-declared",
  "policy.environment-declared",
  "policy.declarations-match-tools",
  "policy.untrusted-output-declared",
];

const failed = async (flaws: Flaws) => (await runConformance(deskApp(flaws))).results.filter((r) => !r.ok).map((r) => r.id);

describe("a known-good product", () => {
  it("passes every rule, and runs each new one", async () => {
    const { ok, results } = await runConformance(deskApp());
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.map((r) => r.id)).toEqual(expect.arrayContaining(NEW_RULES));
    expect(formatResults(results).split("\n").every((l) => l.startsWith("ok   "))).toBe(true);
  });
});

describe("known-bad products fail the rule they break", () => {
  const cases: [keyof Flaws, string[]][] = [
    // Verifying nothing breaks every signature rule at once.
    ["anySignature", ["webhook.bad-signature-refused", "webhook.tampered-refused", "webhook.stale-refused", "webhook.replay-outside-window-refused"]],
    ["wideWindow", ["webhook.replay-outside-window-refused", "webhook.stale-refused"]],
    ["noDedupe", ["webhook.redelivery-idempotent"]],
    // No dedupe record: the redelivery reopens the ticket a person deleted in between.
    ["ledgerless", ["webhook.redelivery-idempotent"]],
    ["arrivalOrder", ["webhook.out-of-order-converges"]],
    ["keepsRemoved", ["lifecycle.member-removed-ends-access"]],
    ["roleChangeAdds", ["lifecycle.role-change-never-widens"]],
    ["membershipArrivalOrder", ["lifecycle.role-change-out-of-order", "lifecycle.team-footing-out-of-order"]],
    ["mergesTeams", ["lifecycle.team-footing-out-of-order"]],
    ["eraseDeletesWork", ["lifecycle.person-erased-replaces-names"]],
    ["eraseKeepsName", ["lifecycle.person-erased-replaces-names"]],
    // The full name is gone, so only a search for each part finds what is left.
    ["eraseKeepsFamilyName", ["lifecycle.person-erased-replaces-names"]],
    ["trustsDataOrg", ["lifecycle.cross-org-ignored"]],
    ["randomKey", ["events.idempotency-key-stable"]],
    ["dropsCause", ["events.cause-carried"]],
    ["resetsHop", ["events.hop-not-lowered"]],
    ["untraced", ["trace.outbound-traceparent"]],
    ["newTrace", ["trace.inbound-continued"]],
    // Each delivery has its own trace, so a trace cached from an earlier one shows.
    ["staleTrace", ["trace.inbound-continued"]],
    ["untracedPublish", ["trace.self-initiated-traceparent"]],
    ["undeclaredTool", ["policy.tools-declared"]],
    ["deleteAsWrite", ["policy.irreversible-declared"]],
    ["spendAsWrite", ["policy.spend-declared"]],
    ["openWorldAsRead", ["policy.irreversible-declared"]],
    ["undeclaredEnvironment", ["policy.environment-declared"]],
    ["factOnMissingArgument", ["policy.declarations-match-tools"]],
    ["inverseWrongParameter", ["policy.declarations-match-tools", "policy.compensation-round-trip"]],
    ["inverseRestoresNothing", ["policy.compensation-round-trip"]],
    ["countFromString", ["policy.declarations-match-tools"]],
    ["factWrongType", ["policy.declarations-match-tools"]],
    ["openWorldTrusted", ["policy.untrusted-output-declared"]],
    ["longToolName", ["clients.tool-names"]],
    ["topLevelOneOf", ["clients.tool-schemas"]],
    ["unannotatedWrite", ["clients.tool-annotations"]],
    ["noCors", ["clients.browser"]],
    ["noChallenge", ["clients.claude", "clients.claude-code", "clients.chatgpt", "clients.chatgpt-callback", "clients.chatgpt-cimd", "clients.cursor", "clients.grok-build", "clients.gemini", "clients.browser", "clients.modern"]],
    ["modernError", ["clients.modern"]],
    // The browser profile asks for the newest version, so only it still connects.
    ["newestOnly", ["clients.claude", "clients.claude-code", "clients.chatgpt", "clients.chatgpt-callback", "clients.chatgpt-cimd", "clients.grok"]],
    // Without attribution an outbox's backlog is judged as part of the reaction.
    ["quietRefused", ["webhook.quiet-notice-idempotent"]],
    ["quietCounted", ["webhook.quiet-notice-idempotent"]],
    ["outboxBacklog", ["events.idempotency-key-stable", "events.cause-carried", "events.hop-not-lowered", "trace.inbound-continued"]],
  ];
  it.each(cases)("%s fails exactly %j", async (flaw, rules) => {
    expect((await failed({ [flaw]: true })).sort()).toEqual([...rules].sort());
  });
});

describe("bookkeeping", () => {
  const rule = async (app: Parameters<typeof runConformance>[0], id: string) => (await runConformance(app)).results.find((r) => r.id === id);

  it("a receipt ledger the app does not name as bookkeeping counts as state", async () => {
    const app = deskApp();
    // The two rules that compare state across deliveries the app must ignore.
    expect((await runConformance({ ...app, bookkeeping: undefined })).results.filter((r) => !r.ok).map((r) => r.id)).toEqual(["lifecycle.cross-org-ignored", "lifecycle.other-app-removal-ignored"]);
    expect((await rule({ ...app, bookkeeping: undefined }, "lifecycle.cross-org-ignored"))?.detail).toMatch(/the app's state changed$/);
  });

  it("excluding domain state still fails a cross-org change to it", async () => {
    const app = deskApp({ trustsDataOrg: true });
    expect((await rule({ ...app, bookkeeping: ["received", "members"] }, "lifecycle.cross-org-ignored"))?.ok).toBe(false);
  });

  it("a delivery that changes only bookkeeping does not count as acted on", async () => {
    const app = deskApp();
    const r = await rule({ ...app, bookkeeping: ["received", "tickets", "log"] }, "webhook.redelivery-idempotent");
    expect(r?.detail).toMatch(/first delivery changed nothing outside bookkeeping/);
  });

  it("names are searched in bookkeeping too", async () => {
    const app = deskApp({ eraseKeepsName: true });
    expect((await rule({ ...app, bookkeeping: ["received", "work"] }, "lifecycle.person-erased-replaces-names"))?.ok).toBe(false);
  });

  it("refuses bookkeeping over a snapshot that is not an object", async () => {
    const app = deskApp();
    expect((await rule({ ...app, snapshot: async () => [1] }, "webhook.redelivery-idempotent"))?.detail).toMatch(/snapshot must resolve to an object/);
  });
});

describe("erasure", () => {
  it("needs the seeded name in the snapshot, not only the email", async () => {
    const app = deskApp();
    const members = app.members!;
    const nameless = { ...members, seed: (m: Parameters<typeof members.seed>[0]) => members.seed({ ...m, name: "", givenName: "", familyName: "" }) };
    const r = (await runConformance({ ...app, members: nameless })).results.find((x) => x.id === "lifecycle.person-erased-replaces-names");
    expect(r?.detail).toMatch(/^the snapshot does not show the seeded person's name \(Ysolde Brackenridge, or Ysolde or Brackenridge alone\)/);
  });
});

describe("self-initiated calls", () => {
  const rule = async (app: Parameters<typeof runConformance>[0]) => (await runConformance(app)).results.find((r) => r.id === "trace.self-initiated-traceparent");

  it("fails a publish hook that makes no calls through the platform", async () => {
    expect((await rule({ ...deskApp(), publish: async () => undefined }))?.detail).toMatch(/^publish made no calls/);
  });

  it("fails a call that carries a delivery's trace with no delivery behind it", async () => {
    const stale = (p: { fetch: typeof fetch; eventsUrl: string }) => inTrace("desk", () => tracedFetch(p.fetch)(`${p.eventsUrl}/v1/subscriptions`), DELIVERY_TRACEPARENT);
    expect((await rule({ ...deskApp(), publish: stale }))?.detail).toMatch(/continue a delivery's trace/);
  });

  it("is skipped without the hook", async () => {
    expect(await rule({ ...deskApp(), publish: undefined })).toBeUndefined();
  });
});

describe("required adapters", () => {
  it("fails a manifest's promises it cannot check, naming the missing adapter", async () => {
    const app = deskApp();
    const { results } = await runConformance({ manifest: app.manifest, webhookSecret: app.webhookSecret, receiveWebhook: app.receiveWebhook });
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    expect(byId["policy.tools-declared"]).toEqual({ id: "policy.tools-declared", ok: false, detail: "manifest declares mcp but no mcpTools adapter was supplied" });
    expect(byId["lifecycle.member-removed-ends-access"]?.detail).toBe("manifest subscribes to com.admetos.accounts.member.removed but no members adapter was supplied");
    expect(byId["lifecycle.cross-org-ignored"]?.detail).toMatch(/no members, snapshot adapter/);
    // Optional behaviour is skipped, not failed.
    expect(byId["webhook.out-of-order-converges"]).toBeUndefined();
    expect(byId["events.cause-carried"]).toBeUndefined();
  });

  it("says why a vacuous redelivery check cannot pass", async () => {
    const app = deskApp();
    const { results } = await runConformance({ ...app, snapshot: async () => ({}) });
    expect(results.find((r) => r.id === "webhook.redelivery-idempotent")?.detail).toMatch(/first delivery changed nothing/);
  });

  it("fails a reaction that never reaches the fake bus", async () => {
    const app = deskApp();
    const { results } = await runConformance({ ...app, react: async () => undefined });
    expect(results.find((r) => r.id === "events.idempotency-key-stable")?.detail).toMatch(/published nothing/);
  });

  it("checks irreversible contradictions from the manifest alone", async () => {
    const m = deskApp().manifest;
    const contradictory = { ...m, mcp: { ...m.mcp, tools: [{ name: "drop_table", effect: "destructive", irreversible: false }] } };
    const { results } = await runConformance({ manifest: contradictory });
    expect(results.find((r) => r.id === "policy.irreversible-declared")).toMatchObject({ ok: false, detail: expect.stringMatching(/^drop_table: destructive is always irreversible/) });
  });
});

describe("recordingBus", () => {
  const trigger = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", subject: "urn:admetos:operate:task:t1", orgid: "org_aaaaaaaa", actortype: "user", actorid: "usr_ada00001", hopcount: 1, correlationid: "evt_origin01" });

  it("stores one event per key, fails on demand and checks reactions", async () => {
    const bus = recordingBus({ app: "desk" });
    const derived = deriveEvent(trigger, { source: "adm://desk", type: "com.admetos.desk.ticket.opened", actortype: "system", actorid: "desk" });
    if (!derived.ok) throw new Error("derive failed");
    const post = (e: unknown) => bus.fetch(`${bus.eventsUrl}/v1/events`, { method: "POST", body: JSON.stringify({ events: [e] }), headers: { traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" } });
    bus.failNext(1);
    expect((await post(derived.event)).status).toBe(503);
    expect((await post(derived.event)).status).toBe(200);
    const again = deriveEvent(trigger, { source: "adm://desk", type: "com.admetos.desk.ticket.opened", actortype: "system", actorid: "desk" });
    const res = await post(again.ok && again.event);
    expect(await res.json()).toMatchObject({ accepted: [derived.event.id] });
    expect(bus.stored).toHaveLength(1);
    expect(bus.reactionProblems(trigger)).toEqual([]);

    const orphan = EventEnvelope.parse(createEvent({ source: "adm://desk", type: "com.admetos.desk.ticket.opened", orgid: "org_aaaaaaaa", actortype: "system", actorid: "desk" }));
    const mark = bus.sent.length;
    await bus.fetch(`${bus.eventsUrl}/v1/events`, { method: "POST", body: JSON.stringify({ events: [orphan] }) });
    expect(bus.reactionProblems(trigger, mark).map((p) => p.replace(/^sent\[\d+\] \S+: /, ""))).toEqual([
      "no idempotencykey",
      `causationid is absent, not the trigger ${trigger.id}`,
      "correlationid is absent, not evt_origin01",
      "hopcount 0 is not above the trigger's 1",
    ]);
    expect(untracedRequests(bus.requests)).toEqual([`POST ${bus.eventsUrl}/v1/events`]);
  });

  it("answers the token endpoint as Accounts does, so a real publish path runs unwrapped", async () => {
    const bus = recordingBus({ app: "desk", issuer: "https://accounts.example", scopes: ["events:publish", "events:subscribe", "context:read"] });
    const t = await appToken({ issuer: "https://accounts.example", clientId: "desk", clientSecret: "s", org: "org_aaaaaaaa", resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: bus.fetch });
    expect(t).toMatchObject({ token_type: "Bearer", expires_in: FAKE_TOKEN_TTL_SECONDS, scope: "events:publish" });
    const claims = JSON.parse(atob(t.access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(claims).toMatchObject({ iss: "https://accounts.example", sub: "desk", aud: EVENTS_AUDIENCE, app: "desk", scope: "events:publish", org: { id: "org_aaaaaaaa", role: "app" } });
    expect(claims.exp - claims.iat).toBe(FAKE_TOKEN_TTL_SECONDS);
    // Without a scope parameter, everything granted.
    expect((await appToken({ issuer: "https://accounts.example", clientId: "desk", clientSecret: "s", org: "org_aaaaaaaa", fetch: bus.fetch })).scope).toBe("events:publish events:subscribe context:read");
    expect(bus.tokens.map((x) => x.grantType)).toEqual(["client_credentials", "client_credentials"]);
    // The refusals a token request can get.
    const post = (body: Record<string, string>, headers: Record<string, string> = { authorization: `Basic ${btoa("desk:s")}` }) =>
      bus.fetch("https://accounts.example/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body).toString() });
    expect(await (await post({ grant_type: "client_credentials", org: "o" }, {})).json()).toEqual({ error: "invalid_client" });
    expect(await (await post({ grant_type: "password" })).json()).toEqual({ error: "unsupported_grant_type" });
    expect((await post({ grant_type: "client_credentials", org: "o", scope: "wallet:charge" })).status).toBe(400);
    expect(await (await post({ grant_type: "refresh_token", refresh_token: "rt" })).json()).toMatchObject({ token_type: "Bearer", refresh_token: expect.stringMatching(/^rt_/) });
    // Another origin is not the issuer.
    await expect(appToken({ issuer: "https://accounts.evil.example", clientId: "desk", clientSecret: "s", org: "o", fetch: bus.fetch })).rejects.toBeInstanceOf(TokenRequestError);
  });

  it("lists, creates and deletes subscriptions as the bus does", async () => {
    const bus = recordingBus({ app: "desk" });
    const sub = (path = "", init?: RequestInit) => bus.fetch(`${bus.eventsUrl}/v1/subscriptions${path}`, init);
    const created = await sub("", { method: "POST", body: JSON.stringify({ filter: "com.admetos.operate.task.*", endpoint: "https://desk.example/hooks" }) });
    expect(created.status).toBe(201);
    const { id, secret } = (await created.json()) as { id: string; secret: string };
    expect(secret).toMatch(/^whsec_/);
    expect(await (await sub()).json()).toEqual({ subscriptions: [expect.objectContaining({ id, filter: "com.admetos.operate.task.*", status: "active" })] });
    expect(JSON.stringify(await (await sub()).json())).not.toContain(secret);
    expect((await sub("", { method: "POST", body: JSON.stringify({ filter: "x", endpoint: "http://desk.example" }) })).status).toBe(400);
    expect((await sub(`/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await sub(`/${id}`, { method: "DELETE" })).status).toBe(404);
    expect(bus.subscriptions).toEqual([]);
  });

  it("refuses an event outside the app's namespace, as the bus does", async () => {
    const bus = recordingBus({ app: "desk" });
    const res = await bus.fetch(`${bus.eventsUrl}/v1/events`, { method: "POST", body: JSON.stringify({ events: [trigger] }) });
    expect(res.status).toBe(400);
    expect(bus.refusals[0]).toMatch(/desk may not publish com.admetos.operate.task.created/);
    expect(bus.stored).toEqual([]);
  });
});

describe("redelivery after a change", () => {
  const rule = async (app: Parameters<typeof runConformance>[0]) => (await runConformance(app)).results.find((r) => r.id === "webhook.redelivery-idempotent");

  it("cannot tell a missing dedupe record from an idempotent event without undoInbound", async () => {
    expect(await rule({ ...deskApp({ ledgerless: true }), undoInbound: undefined })).toEqual({ id: "webhook.redelivery-idempotent", ok: true });
  });

  it("fails a dedupe-less app once a person changes what the delivery did", async () => {
    expect((await rule(deskApp({ ledgerless: true })))?.detail).toMatch(/applied the event again over the change undoInbound made/);
  });

  it("fails an undoInbound that changes nothing", async () => {
    expect((await rule({ ...deskApp(), undoInbound: async () => undefined }))?.detail).toBe("undoInbound changed nothing, so a redelivery that applies the event again cannot show");
  });
});

describe("not applicable", () => {
  /** The desk has no token, logout or object adapters; it says why each rule that needs one does not apply. */
  const reasons = Object.fromEntries(
    [...RULE_IDS.filter((id) => id.startsWith("token.")), "mcp.gateway-token-refused", "logout.backchannel-accepted", "objects.events-name-their-record"].map((id) => [id, "the desk takes no Admetos tokens and publishes no records"]),
  );
  const run = (notApplicable: Record<string, string>, over: Partial<Parameters<typeof runConformance>[0]> = {}) => runConformance({ ...deskApp(), ...over, notApplicable });

  it("accounts for every rule: each one ran or says why it does not apply", async () => {
    const { ok, results } = await run(reasons);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.map((r) => r.id)).toEqual(RULE_IDS);
    expect(results.find((r) => r.id === "token.valid-accepted")).toEqual({ id: "token.valid-accepted", ok: true, notApplicable: "the desk takes no Admetos tokens and publishes no records" });
    // The manifest declares no objects: the suite's own reason.
    expect(results.find((r) => r.id === "objects.urls-on-app-hosts")).toEqual({ id: "objects.urls-on-app-hosts", ok: true, notApplicable: "the manifest declares no objects" });
    const lines = formatResults(results).split("\n");
    expect(lines).toContain("n/a  objects.urls-on-app-hosts: the manifest declares no objects");
    expect(lines).toContain("ok   webhook.redelivery-idempotent");
  });

  it("fails a rule skipped for a missing adapter that is not listed", async () => {
    const { results } = await run({ ...reasons, "logout.backchannel-accepted": undefined as unknown as string });
    expect(results.find((r) => r.id === "logout.backchannel-accepted")?.detail).toBe("named not applicable with no reason; say why it does not apply");
    const { [`logout.backchannel-accepted`]: _, ...rest } = reasons;
    const unlisted = (await run(rest)).results.find((r) => r.id === "logout.backchannel-accepted");
    expect(unlisted).toEqual({ id: "logout.backchannel-accepted", ok: false, detail: "skipped: no receiveLogout adapter; supply it, or name the rule in notApplicable with the reason it does not apply" });
  });

  it("fails an empty reason", async () => {
    const { results } = await run({ ...reasons, "token.valid-accepted": "  " });
    expect(results.find((r) => r.id === "token.valid-accepted")).toEqual({ id: "token.valid-accepted", ok: false, detail: "named not applicable with no reason; say why it does not apply" });
  });

  it("fails a listed rule that would run, without running it", async () => {
    const { results } = await run({ ...reasons, "events.cause-carried": "we publish nothing" }, deskApp({ dropsCause: true }));
    expect(results.find((r) => r.id === "events.cause-carried")?.detail).toBe("named not applicable (we publish nothing), but every adapter it needs is supplied, so it would run: take it out of notApplicable");
  });

  it("fails a rule the manifest promises", async () => {
    const { results } = await run({ ...reasons, "policy.tools-declared": "later" }, { mcpTools: undefined });
    expect(results.find((r) => r.id === "policy.tools-declared")?.detail).toBe("named not applicable (later), but the manifest declares mcp, so it applies");
  });

  it("fails an id the suite does not have, and manifest.valid", async () => {
    const { results } = await run({ ...reasons, "token.vaild-accepted": "typo", "manifest.valid": "no" });
    expect(results.slice(-2)).toEqual([
      { id: "token.vaild-accepted", ok: false, detail: "named not applicable, but the suite has no rule or rule group with this name" },
      { id: "manifest.valid", ok: false, detail: "named not applicable, but manifest.valid always runs" },
    ]);
  });

  it("prints a listed rule as n/a with its reason", async () => {
    const { results } = await run({ ...reasons, "webhook.out-of-order-converges": "the desk keeps no order" }, { ordering: undefined });
    expect(formatResults(results)).toContain("n/a  webhook.out-of-order-converges: the desk keeps no order");
  });
});

describe("rule groups", () => {
  const groupReasons = {
    TOKEN_RULES: "the desk takes no Admetos tokens",
    AGENT_TOKEN_RULES: "the desk serves no agents",
    "logout.backchannel-accepted": "the desk keeps no sessions",
    "objects.events-name-their-record": "the desk publishes no records",
  };
  const run = (notApplicable: Record<string, string>, over: Partial<Parameters<typeof runConformance>[0]> = {}) => runConformance({ ...deskApp(), ...over, notApplicable });

  it("name rules the suite has, each in one group", () => {
    const all = Object.values(RULE_GROUPS).flat();
    expect(all.filter((id) => !RULE_IDS.includes(id))).toEqual([]);
    expect(new Set(all).size).toBe(all.length);
  });

  it("stand for each of their rules, with one reason, each still listed", async () => {
    const { ok, results } = await run(groupReasons);
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
    expect(results.map((r) => r.id)).toEqual(RULE_IDS);
    for (const id of RULE_GROUPS.TOKEN_RULES) expect(results.find((r) => r.id === id)).toEqual({ id, ok: true, notApplicable: "the desk takes no Admetos tokens" });
    expect(formatResults(results)).toContain("n/a  token.agent-person-token-refused: the desk serves no agents");
  });

  it("give way to a rule listed by its own id", async () => {
    const { results } = await run({ ...groupReasons, "token.unsigned-refused": "no tokens at all" });
    expect(results.find((r) => r.id === "token.unsigned-refused")).toEqual({ id: "token.unsigned-refused", ok: true, notApplicable: "no tokens at all" });
  });

  it("fail each rule that would run", async () => {
    const { results } = await run({ ...groupReasons, REACTION_RULES: "we publish nothing" });
    const failed = results.filter((r) => !r.ok);
    expect(failed.map((r) => r.id)).toEqual([...RULE_GROUPS.REACTION_RULES]);
    expect(failed[0]?.detail).toBe("named not applicable through REACTION_RULES (we publish nothing), but every adapter it needs is supplied, so it would run: take it out of notApplicable");
  });

  it("fail each rule for an empty reason", async () => {
    const { results } = await run({ ...groupReasons, AGENT_TOKEN_RULES: "" });
    expect(results.filter((r) => !r.ok).map((r) => [r.id, r.detail])).toEqual(RULE_GROUPS.AGENT_TOKEN_RULES.map((id) => [id, "named not applicable through AGENT_TOKEN_RULES with no reason; say why it does not apply"]));
  });

  describe("expandNotApplicable", () => {
    it("gives one reason per rule, in suite order, a rule's own reason first", () => {
      const out = expandNotApplicable({ "objects.events-name-their-record": "no records", AGENT_TOKEN_RULES: "no agents", "token.agent-person-token-refused": "its own" });
      expect(Object.keys(out)).toEqual(RULE_IDS.filter((id) => id in out));
      expect(Object.keys(out).sort()).toEqual([...RULE_GROUPS.AGENT_TOKEN_RULES, "objects.events-name-their-record"].sort());
      expect(out["token.agent-person-token-refused"]).toBe("its own");
      expect(RULE_GROUPS.AGENT_TOKEN_RULES.filter((id) => id !== "token.agent-person-token-refused").every((id) => out[id] === "no agents")).toBe(true);
    });

    it("rejects a key that names no rule or group, and manifest.valid", () => {
      expect(() => expandNotApplicable({ TOKEN_RULES: "none", "token.vaild-accepted": "typo", TOKEN_RULE: "typo" })).toThrow(
        "notApplicable: token.vaild-accepted: named not applicable, but the suite has no rule or rule group with this name; TOKEN_RULE: named not applicable, but the suite has no rule or rule group with this name",
      );
      expect(() => expandNotApplicable({ "manifest.valid": "no" })).toThrow("manifest.valid always runs");
    });

    it("means the same to the suite as what it expanded", async () => {
      const grouped = await run(groupReasons);
      const expanded = await run(expandNotApplicable(groupReasons));
      expect(expanded.results).toEqual(grouped.results);
    });
  });

  it("fail a rule the manifest promises", async () => {
    const { results } = await run({ ...groupReasons, POLICY_RULES: "later" }, { mcpTools: undefined, spendingTools: undefined });
    expect(results.find((r) => r.id === "policy.tools-declared")?.detail).toBe("named not applicable through POLICY_RULES (later), but the manifest declares mcp, so it applies");
  });
});

describe("a secret per subscription", () => {
  it("signs each delivery with the secret of the subscription it goes out under", async () => {
    const { ok, results } = await runConformance(await deskWithSubscriptions());
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(ok).toBe(true);
  });

  it("fails an app that verifies every delivery with one of its secrets", async () => {
    const failed = (await runConformance(await deskWithSubscriptions({ oneSecret: true }))).results.filter((r) => !r.ok).map((r) => r.id);
    expect(failed.sort()).toEqual([
      "lifecycle.installation-removed-ends-access",
      "lifecycle.member-removed-ends-access",
      "lifecycle.organization-deleted-ends-access",
      "lifecycle.other-app-removal-ignored",
      "lifecycle.person-erased-replaces-names",
      "lifecycle.role-change-never-widens",
      "lifecycle.role-change-out-of-order",
      "lifecycle.team-footing-out-of-order",
      // The quiet notice comes under its own subscription, so it is signed with that one's secret.
      "webhook.quiet-notice-idempotent",
    ]);
  });

  it("says when the app has no subscription for a delivery", async () => {
    const r = (await runConformance({ ...(await deskWithSubscriptions()), webhookSecret: () => undefined })).results.find((x) => x.id === "webhook.signed-accepted");
    expect(r?.detail).toBe(`webhookSecret gave no secret for a com.admetos.operate.task.conformance_probe delivery in ${TEST_ORG.id}: subscribe to it first, as the app does`);
  });

  it("recordingBus keeps each secret and answers the one for an event's type and org", async () => {
    const bus = recordingBus({ app: "desk", issuer: "https://accounts.example" });
    const token = async (org: string) => (await appToken({ issuer: "https://accounts.example", clientId: "desk", clientSecret: "s", org, fetch: bus.fetch })).access_token;
    const create = async (filter: string, org: string) =>
      (await (await bus.fetch(`${bus.eventsUrl}/v1/subscriptions`, { method: "POST", headers: { authorization: `Bearer ${await token(org)}` }, body: JSON.stringify({ filter, endpoint: "https://desk.example/hooks" }) })).json()) as { id: string; secret: string };
    const tasks = await create("com.admetos.operate.task.*", "org_aaaaaaaa");
    const members = await create("com.admetos.accounts.member.*", "org_aaaaaaaa");
    const elsewhere = await create("com.admetos.operate.task.*", "org_bbbbbbbb");
    expect(bus.secrets).toEqual({ [tasks.id]: tasks.secret, [members.id]: members.secret, [elsewhere.id]: elsewhere.secret });
    expect(bus.secretFor({ type: "com.admetos.operate.task.created", orgid: "org_aaaaaaaa" })).toBe(tasks.secret);
    expect(bus.secretFor({ type: "com.admetos.accounts.member.removed", orgid: "org_aaaaaaaa" })).toBe(members.secret);
    expect(bus.secretFor({ type: "com.admetos.operate.task.created", orgid: "org_bbbbbbbb" })).toBe(elsewhere.secret);
    expect(bus.secretFor({ type: "com.admetos.accounts.member.removed", orgid: "org_bbbbbbbb" })).toBeUndefined();
    // The listing never carries a secret, and a deleted subscription signs nothing.
    const as = async (org: string) => ({ authorization: `Bearer ${await token(org)}` });
    expect(JSON.stringify(await (await bus.fetch(`${bus.eventsUrl}/v1/subscriptions`, { headers: await as("org_aaaaaaaa") })).json())).not.toContain("whsec_");
    await bus.fetch(`${bus.eventsUrl}/v1/subscriptions/${tasks.id}`, { method: "DELETE", headers: await as("org_aaaaaaaa") });
    expect(bus.secretFor({ type: "com.admetos.operate.task.created", orgid: "org_aaaaaaaa" })).toBeUndefined();
    expect(bus.secrets[tasks.id]).toBe(tasks.secret);
  });

  it("recordingBus lists and deletes subscriptions in the token's org only, as the bus does", async () => {
    const bus = recordingBus({ app: "desk", issuer: "https://accounts.example" });
    const as = async (org: string) => ({ authorization: `Bearer ${(await appToken({ issuer: "https://accounts.example", clientId: "desk", clientSecret: "s", org, fetch: bus.fetch })).access_token}` });
    const sub = async (org: string, path = "", init: RequestInit = {}) => bus.fetch(`${bus.eventsUrl}/v1/subscriptions${path}`, { ...init, headers: await as(org) });
    const a = (await (await sub("org_aaaaaaaa", "", { method: "POST", body: JSON.stringify({ filter: "com.admetos.*.claim.*", endpoint: "https://desk.example/hooks" }) })).json()) as { id: string };
    const b = (await (await sub("org_bbbbbbbb", "", { method: "POST", body: JSON.stringify({ filter: "com.admetos.*.claim.*", endpoint: "https://desk.example/hooks" }) })).json()) as { id: string };
    const ids = async (org: string) => ((await (await sub(org)).json()) as { subscriptions: { id: string }[] }).subscriptions.map((x) => x.id);
    expect(await ids("org_aaaaaaaa")).toEqual([a.id]);
    expect(await ids("org_bbbbbbbb")).toEqual([b.id]);
    expect((await sub("org_aaaaaaaa", `/${b.id}`, { method: "DELETE" })).status).toBe(404);
    expect(await ids("org_bbbbbbbb")).toEqual([b.id]);
    expect((await sub("org_bbbbbbbb", `/${b.id}`, { method: "DELETE" })).status).toBe(204);
    expect(bus.subscriptions.map((x) => x.id)).toEqual([a.id]);
    // An app wildcard reaches every app's claims in its own org.
    expect(bus.secretFor({ type: "com.admetos.symbolic.claim.graded", orgid: "org_aaaaaaaa" })).toBeDefined();
    expect(bus.secretFor({ type: "com.admetos.symbolic.claim.graded", orgid: "org_bbbbbbbb" })).toBeUndefined();
  });
});

describe("attribution", () => {
  const failing = async (app: Parameters<typeof runConformance>[0]) => (await runConformance(app)).results.filter((r) => !r.ok);
  const ticketFor = (t: EventEnvelope | undefined) => [`urn:admetos:desk:ticket:${parseUrn(t?.subject ?? "")?.id}`];

  it("by causation, ignores an outbox's backlog sent alongside the reaction", async () => {
    expect(await failing({ ...deskApp({ outboxBacklog: true }), attribute: byCausation })).toEqual([]);
  });

  it("by subject, does the same", async () => {
    expect(await failing({ ...deskApp({ outboxBacklog: true }), attribute: bySubject(ticketFor) })).toEqual([]);
  });

  it("still fails the reaction's own flaws", async () => {
    expect((await failing({ ...deskApp({ outboxBacklog: true, resetsHop: true }), attribute: bySubject(ticketFor) })).map((r) => r.id)).toEqual(["events.hop-not-lowered"]);
  });

  it("fails every reaction rule when it names none of what the app sent", async () => {
    const failed = await failing({ ...deskApp({ dropsCause: true }), attribute: byCausation });
    expect(failed.map((r) => r.id)).toEqual(["events.idempotency-key-stable", "events.cause-carried", "events.hop-not-lowered", "trace.outbound-traceparent", "trace.inbound-continued"]);
    expect(failed[0]?.detail).toMatch(/^the app sent \d+ events while reacting, and attribute named none of them as the reaction$/);
  });

  it("narrows publish to the record it is about", async () => {
    const desk = deskApp();
    // A drained row from a delivery's work, still on that delivery's trace.
    const stale = (p: FakePlatform) =>
      p.fetch(`${p.eventsUrl}/v1/events`, {
        method: "POST",
        headers: { traceparent: DELIVERY_TRACEPARENT, "content-type": "application/json" },
        body: JSON.stringify({ events: [createEvent({ source: "adm://desk", type: "com.admetos.desk.ticket.opened", subject: "urn:admetos:desk:ticket:backlog-1", orgid: TEST_ORG.id, actortype: "system", actorid: "desk" })] }),
      });
    const publish = async (p: FakePlatform) => {
      await desk.publish!(p);
      await stale(p);
    };
    const rule = async (app: Parameters<typeof runConformance>[0]) => (await runConformance(app)).results.find((r) => r.id === "trace.self-initiated-traceparent");
    expect((await rule({ ...desk, publish }))?.detail).toMatch(/continue a delivery's trace/);
    expect(await rule({ ...desk, publish, attribute: bySubject(["urn:admetos:desk:ticket:self-1"]) })).toEqual({ id: "trace.self-initiated-traceparent", ok: true });
  });
});

describe("an outbox that drains with one token, minted on the oldest due row's trace", () => {
  const run = (app: Parameters<typeof runConformance>[0]) => runConformance(app);
  const failing = async (app: Parameters<typeof runConformance>[0]) => (await run(app)).results.filter((r) => !r.ok);
  const tokenTraces = async (desk: ReturnType<typeof deskApp>) => {
    const traces: (string | undefined)[] = [];
    const react: NonNullable<typeof desk.react> = (body, headers, p) =>
      desk.react!(body, headers, {
        ...p,
        fetch: (input, init) => {
          if (String(input).endsWith("/oauth2/token")) traces.push(new Headers(init?.headers).get("traceparent")?.split("-")[1]);
          return p.fetch(input, init);
        },
      });
    const failed = await failing({ ...desk, react, attribute: byCausation });
    return { failed, traces };
  };

  it("leaves the token out when the oldest row is a person's, on a trace no delivery started", async () => {
    const desk = deskApp({}, { outbox: "reactions", oneToken: true, personRow: "first" });
    const { failed, traces } = await tokenTraces(desk);
    expect(failed).toEqual([]);
    expect(desk.drained[0]).toBe("urn:admetos:desk:ticket:person-1");
    // Every token went out on the person's trace, which attribution left out with the person's row.
    expect(new Set(traces).size).toBe(1);
  });

  it("counts the token when the oldest row is the reaction's, on the delivery's trace", async () => {
    const desk = deskApp({}, { outbox: "reactions", oneToken: true, personRow: "last" });
    const { failed, traces } = await tokenTraces(desk);
    expect(failed).toEqual([]);
    expect(desk.drained.at(-1)).toBe("urn:admetos:desk:ticket:person-1");
    expect(desk.drained[0]).toMatch(/ticket:inbound-\d+$/);
    expect(traces.length).toBeGreaterThan(0);
  });

  it("still fails the reaction's own flaws, whichever row is oldest", async () => {
    for (const personRow of ["first", "last"] as const) {
      const desk = deskApp({ resetsHop: true }, { outbox: "reactions", oneToken: true, personRow });
      expect((await failing({ ...desk, attribute: byCausation })).map((r) => r.id)).toEqual(["events.hop-not-lowered"]);
    }
  });

  it("still fails a token on a trace nothing it sent carries", async () => {
    const desk = deskApp({}, { outbox: "reactions", oneToken: true, personRow: "first" });
    const react: NonNullable<typeof desk.react> = async (body, headers, p) => {
      await inTrace("desk", () => appToken({ issuer: p.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: tracedFetch(p.fetch) }));
      await desk.react!(body, headers, p);
    };
    const failed = await failing({ ...desk, react, attribute: byCausation });
    expect(failed.map((r) => r.id)).toEqual(["trace.inbound-continued"]);
    expect(failed[0]?.detail).toMatch(/oauth2\/token carries 00-/);
  });

  it("still counts a token on a trace a counted event also carries", async () => {
    // Attribution that keeps the person's row too: its trace is the reaction's work now, and so is its token.
    const desk = deskApp({}, { outbox: "reactions", oneToken: true, personRow: "first" });
    const keepAll = (await failing({ ...desk, attribute: () => true })).find((r) => r.id === "trace.inbound-continued");
    expect(keepAll?.detail).toMatch(/oauth2\/token carries 00-/);
  });
});

describe("a trace per delivery", () => {
  const failing = async (app: Parameters<typeof runConformance>[0]) => (await runConformance(app)).results.filter((r) => !r.ok);
  const traceId = (tp: string | undefined) => tp?.split("-")[1];

  it("gives each event its own trace, and a redelivery the event's", async () => {
    const desk = deskApp();
    const seen: [string, string | undefined][] = [];
    const receiveWebhook = async (body: string, headers: Record<string, string>) => {
      if (headers.traceparent) seen.push([(JSON.parse(body) as { id: string }).id, traceId(headers.traceparent)]);
      return desk.receiveWebhook!(body, headers);
    };
    expect(await failing({ ...desk, receiveWebhook })).toEqual([]);
    const byEvent = new Map<string, Set<string | undefined>>();
    for (const [id, t] of seen) byEvent.set(id, (byEvent.get(id) ?? new Set()).add(t));
    expect([...byEvent.values()].every((ts) => ts.size === 1)).toBe(true);
    expect(new Set(seen.map(([, t]) => t)).size).toBe(byEvent.size);
    expect(byEvent.size).toBeGreaterThan(3);
    expect(seen.some(([, t]) => t === traceId(DELIVERY_TRACEPARENT))).toBe(false);
  });

  it("passes an outbox that drains earlier deliveries' rows first, on their own traces, with no flush and no attribute", async () => {
    const desk = deskApp({}, { outbox: true });
    expect(await failing(desk)).toEqual([]);
    // Rows the redelivery and ordering rules queued went out during the reaction, before its own ticket, the last.
    expect(desk.drained.length).toBeGreaterThan(2);
    expect(desk.drained.at(-1)).toMatch(/ticket:inbound-\d+$/);
  });

  it("fails an outbox whose rows all carry the first delivery's trace", async () => {
    const failed = await failing(deskApp({ staleTrace: true }, { outbox: true }));
    expect(failed.map((r) => r.id)).toEqual(["trace.inbound-continued"]);
    expect(failed[0]?.detail).toMatch(/an earlier delivery's trace/);
  });

  it("still fails the reaction's own flaws through an outbox", async () => {
    expect((await failing(deskApp({ resetsHop: true }, { outbox: true }))).map((r) => r.id)).toEqual(["events.hop-not-lowered"]);
  });

  describe("token requests", () => {
    const desk = deskApp();
    const mint = (p: FakePlatform) => appToken({ issuer: p.issuer, clientId: "desk", clientSecret: "desk-secret", org: TEST_ORG.id, resource: EVENTS_AUDIENCE, fetch: tracedFetch(p.fetch) });
    const rule = async (react: NonNullable<typeof desk.react>) => (await runConformance({ ...desk, react })).results.find((r) => r.id === "trace.inbound-continued");

    it("count for the reaction on its trace", async () => {
      expect(await rule(async (body, headers, p) => {
        await desk.react!(body, headers, p);
        await inTrace("desk", () => mint(p), headers.traceparent);
      })).toEqual({ id: "trace.inbound-continued", ok: true });
    });

    it("do not count on an earlier delivery's trace", async () => {
      let earlier: string | undefined;
      const app = { ...desk, receiveWebhook: async (body: string, headers: Record<string, string>) => ((earlier ??= headers.traceparent), desk.receiveWebhook!(body, headers)) };
      const react: NonNullable<typeof desk.react> = async (body, headers, p) => {
        await inTrace("desk", () => mint(p), earlier);
        await desk.react!(body, headers, p);
      };
      expect((await runConformance({ ...app, react })).results.find((r) => r.id === "trace.inbound-continued")).toEqual({ id: "trace.inbound-continued", ok: true });
    });

    it("count, and fail, on a trace no delivery started", async () => {
      const r = await rule(async (body, headers, p) => {
        await inTrace("desk", () => mint(p));
        await desk.react!(body, headers, p);
      });
      expect(r?.detail).toMatch(/oauth2\/token carries 00-/);
    });
  });
});

describe("client sign-in rules (ADR 0058)", () => {
  const ISSUER = "https://accounts.admetos.org";
  const meta = { authorization_response_iss_parameter_supported: true };

  it("name every profile's rule in CLIENT_PROFILE_RULES, so one reason covers them all", () => {
    expect([...RULE_GROUPS.CLIENT_PROFILE_RULES].sort()).toEqual(Object.keys(CLIENT_PROFILES).map((id) => `clients.${id}`).sort());
    expect(Object.keys(expandNotApplicable({ CLIENT_PROFILE_RULES: "reached through the gateway" })).sort()).toEqual(RULE_IDS.filter((id) => /^clients\.(?!tool-)/.test(id)).sort());
  });

  it("ChatGPT takes the stable callback only with a matching iss", () => {
    const ok = `${CLIENT_PROFILES.chatgpt.redirectUri}?code=c1&state=s&iss=${encodeURIComponent(ISSUER)}`;
    expect(authorizationResponseProblems(CLIENT_PROFILES.chatgpt, meta, ok, ISSUER)).toEqual([]);
    expect(authorizationResponseProblems(CLIENT_PROFILES.chatgpt, meta, `${CLIENT_PROFILES.chatgpt.redirectUri}?code=c1&state=s`, ISSUER)).toEqual([
      "the authorization response carries no iss although the server advertises it",
    ]);
    expect(authorizationResponseProblems(CLIENT_PROFILES.chatgpt, meta, `${CLIENT_PROFILES.chatgpt.redirectUri}?code=c1&iss=https%3A%2F%2Fevil.example`, ISSUER)).toEqual([
      `the authorization response names issuer https://evil.example, not ${ISSUER}`,
    ]);
    expect(authorizationResponseProblems(CLIENT_PROFILES.chatgpt, {}, ok, ISSUER)).toEqual(["the authorization server does not advertise issuer identification"]);
  });

  it("ChatGPT's per-connector callback needs no issuer identification", () => {
    const cb = `${CLIENT_PROFILES["chatgpt-callback"].redirectUri}?code=c1&state=s`;
    expect(authorizationResponseProblems(CLIENT_PROFILES["chatgpt-callback"], {}, cb, ISSUER)).toEqual([]);
  });

  it("an authorization server is read as each client reads it", async () => {
    const asMeta = (extra: Record<string, unknown>) => ({
      issuer: ISSUER,
      code_challenge_methods_supported: ["S256"],
      registration_endpoint: `${ISSUER}/oauth2/register`,
      ...extra,
    });
    const endpoint = (metadata: Record<string, unknown>) => {
      const desk = deskMcpEndpoint({}, async () => ({ tools: [{ name: "list_tickets", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }] }));
      return {
        ...desk,
        authorizationServer: true,
        fetch: async (req: Request) => (req.url.startsWith(`${ISSUER}/.well-known/`) ? Response.json(metadata) : desk.fetch(req)),
      };
    };
    const full = endpoint(asMeta({ authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true }));
    for (const id of ["chatgpt", "chatgpt-cimd", "chatgpt-callback", "claude"] as const) expect(await checkMcpClient(CLIENT_PROFILES[id], full), id).toEqual([]);
    const bare = endpoint(asMeta({}));
    expect((await checkMcpClient(CLIENT_PROFILES.chatgpt, bare)).join("\n")).toMatch(/authorization_response_iss_parameter_supported/);
    expect((await checkMcpClient(CLIENT_PROFILES["chatgpt-cimd"], bare)).join("\n")).toMatch(/client_id_metadata_document_supported/);
    expect(await checkMcpClient(CLIENT_PROFILES["chatgpt-callback"], bare)).toEqual([]);
  });
});
