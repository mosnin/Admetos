import { describe, expect, it } from "vitest";
import { EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk";
import { deriveEvent } from "@admetos/sdk/safety";
import { formatResults, recordingBus, runConformance, untracedRequests } from "../src/index.js";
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
    ["trustsDataOrg", ["lifecycle.cross-org-ignored"]],
    ["randomKey", ["events.idempotency-key-stable"]],
    ["dropsCause", ["events.cause-carried"]],
    ["resetsHop", ["events.hop-not-lowered"]],
    ["untraced", ["trace.outbound-traceparent"]],
    ["newTrace", ["trace.inbound-continued"]],
    ["undeclaredTool", ["policy.tools-declared"]],
    ["deleteAsWrite", ["policy.irreversible-declared"]],
    ["spendAsWrite", ["policy.spend-declared"]],
  ];
  it.each(cases)("%s fails exactly %j", async (flaw, rules) => {
    expect((await failed({ [flaw]: true })).sort()).toEqual([...rules].sort());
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

  it("refuses an event outside the app's namespace, as the bus does", async () => {
    const bus = recordingBus({ app: "desk" });
    const res = await bus.fetch(`${bus.eventsUrl}/v1/events`, { method: "POST", body: JSON.stringify({ events: [trigger] }) });
    expect(res.status).toBe(400);
    expect(bus.refusals[0]).toMatch(/desk may not publish com.admetos.operate.task.created/);
    expect(bus.stored).toEqual([]);
  });
});
