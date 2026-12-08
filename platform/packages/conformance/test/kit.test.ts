import { describe, expect, it } from "vitest";
import { EVENTS_AUDIENCE, EventEnvelope } from "@admetos/contracts";
import { appToken, createEvent, TokenRequestError } from "@admetos/sdk";
import { deriveEvent } from "@admetos/sdk/safety";
import { inTrace, tracedFetch } from "@admetos/sdk/trace";
import { DELIVERY_TRACEPARENT, FAKE_TOKEN_TTL_SECONDS, formatResults, recordingBus, runConformance, untracedRequests } from "../src/index.js";
import { deskApp, type Flaws } from "./fake-product.js";

const NEW_RULES = [
  "webhook.bad-signature-refused",
  "webhook.replay-outside-window-refused",
  "webhook.redelivery-idempotent",
  "webhook.out-of-order-converges",
  "lifecycle.member-removed-ends-access",
  "lifecycle.role-change-never-widens",
  "lifecycle.person-erased-replaces-names",
  "lifecycle.cross-org-ignored",
  "events.idempotency-key-stable",
  "events.cause-carried",
  "events.hop-not-lowered",
  "trace.outbound-traceparent",
  "trace.inbound-continued",
  "trace.self-initiated-traceparent",
  "policy.tools-declared",
  "policy.irreversible-declared",
  "policy.spend-declared",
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
    ["arrivalOrder", ["webhook.out-of-order-converges"]],
    ["keepsRemoved", ["lifecycle.member-removed-ends-access"]],
    ["roleChangeAdds", ["lifecycle.role-change-never-widens"]],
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
    ["untracedPublish", ["trace.self-initiated-traceparent"]],
    ["undeclaredTool", ["policy.tools-declared"]],
    ["deleteAsWrite", ["policy.irreversible-declared"]],
    ["spendAsWrite", ["policy.spend-declared"]],
  ];
  it.each(cases)("%s fails exactly %j", async (flaw, rules) => {
    expect((await failed({ [flaw]: true })).sort()).toEqual([...rules].sort());
  });
});

describe("bookkeeping", () => {
  const rule = async (app: Parameters<typeof runConformance>[0], id: string) => (await runConformance(app)).results.find((r) => r.id === id);

  it("a receipt ledger the app does not name as bookkeeping counts as state", async () => {
    const app = deskApp();
    expect((await runConformance({ ...app, bookkeeping: undefined })).results.filter((r) => !r.ok).map((r) => r.id)).toEqual(["lifecycle.cross-org-ignored"]);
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
