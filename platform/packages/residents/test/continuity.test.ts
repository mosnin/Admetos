import { describe, expect, it } from "vitest";
import { HOME_SETTLE_MS, HOME_UNANSWERED_MS, MESSAGING_EVENT_TYPES, RESIDENT_STORED_TOOLS, messagingUrn, type EventEnvelope, type HomeMessage, type HomeRole, type HomeReplyRequest, type SendResult, type TaintLabel } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { HomeNotSent, ResidentHost, accountsMembers, memoryAlarms, memoryFloor, memoryStore, messagingHome, type GatewayOutcome, type HomePort, type ModelReply, type Person, type ToolSpec } from "../src/index.js";

/** Residents gain continuity (ADR 0076): memory in Stored through the gateway, and a home conversation in Messaging. */

const ORG = "org_aaaaaaaa";
const AGENT_TOKEN = "fake-agent-token-0000000000";
const ADA: Person = { kind: "person", sub: "usr_ada00001", role: "member" };
const BOB = "usr_bob00001";
const ADMIN: Person = { kind: "person", sub: "usr_admin001", role: "admin" };
const T0 = Date.UTC(2026, 11, 14, 9, 0, 0);
const TOOLS: ToolSpec[] = [
  { name: "operate_list_tasks", description: "", inputSchema: { type: "object" }, readOnly: true },
  { name: "operate_create_task", description: "", inputSchema: { type: "object" }, readOnly: false },
];
const MEMORIES = JSON.stringify([{ id: "m1", content: "Acme renews in March; the contact is Dana.", score: 0.9 }]);

function reply(calls: { name: string; arguments?: Record<string, unknown> }[] = [], text = ""): ModelReply {
  return { text, toolCalls: calls.map((c, i) => ({ id: `c${i}`, name: c.name, arguments: c.arguments ?? {} })), usage: { inputTokens: 10, outputTokens: 10 } };
}

function world(o: { stored?: boolean; home?: boolean; members?: Record<string, HomeRole>; tools?: ToolSpec[] } = {}) {
  const state = { now: T0 };
  const store = memoryStore();
  const alarms = memoryAlarms();
  const script: ModelReply[] = [];
  const seen: { system: string; user: string; tools: string[] }[] = [];
  const routes: string[] = [];
  const calls: { name: string; arguments: Record<string, unknown>; key: string; untrusted?: TaintLabel }[] = [];
  const gateway = { answer: (name: string, _args: Record<string, unknown>): GatewayOutcome => (name === RESIDENT_STORED_TOOLS.recall ? { kind: "ok", content: MEMORIES, isError: false } : { kind: "ok", content: "done", isError: false }) };
  // Messaging's home conversation as the host sees it through the port.
  const inbox: HomeMessage[] = [];
  const acked: string[] = [];
  const replies: HomeReplyRequest[] = [];
  const introduced: string[] = [];
  const messaging = { reads: 0, reply: undefined as undefined | ((r: HomeReplyRequest) => SendResult) };
  const home: HomePort = {
    async introduce(_org, _agent, name) {
      introduced.push(name);
    },
    async inbox() {
      messaging.reads++;
      return inbox.filter((m) => !acked.includes(m.id));
    },
    async acknowledge(_org, _agent, ids) {
      acked.push(...ids);
    },
    async reply(_org, req) {
      replies.push(req);
      return messaging.reply?.(req) ?? { id: `msg_${String(replies.length).padStart(26, "0")}` as SendResult["id"], status: "sent" };
    },
  };
  let ids = 0;
  const host = new ResidentHost({
    store,
    alarms,
    floor: memoryFloor(),
    model: {
      async complete({ route, messages, tools }) {
        routes.push(route.model);
        if (messages.length === 2) seen.push({ system: messages[0]!.content, user: messages[1]!.content, tools: tools.map((t) => t.name) });
        return script.shift() ?? reply();
      },
    },
    gateway: {
      async listTools() {
        return o.tools ?? TOOLS;
      },
      async call(_token, call) {
        calls.push({ name: call.name, arguments: call.arguments, key: call.idempotencyKey, ...(call.untrusted ? { untrusted: call.untrusted } : {}) });
        return gateway.answer(call.name, call.arguments);
      },
    },
    wallet: { hold: async () => ({ id: "hold_1" }), capture: async () => undefined, release: async () => undefined },
    principals: { provision: async (_org, key) => ({ agentId: `agt_${key.replace(/-/g, "")}` }), token: async () => AGENT_TOKEN },
    bus: { publish: async () => undefined },
    prices: { "provider/model-a": { input: 3_000_000, output: 15_000_000 }, "provider/model-b": { input: 300_000, output: 1_500_000 } },
    clock: () => state.now,
    newId: () => `res_${String(++ids).padStart(26, "0")}`,
    ...(o.home ? { home } : {}),
    ...(o.stored ? { stored: true } : {}),
    ...(o.members ? { members: { role: async (_org: string, person: string) => o.members![person] ?? null } } : {}),
  });
  return { state, store, alarms, script, seen, routes, calls, gateway, host, inbox, acked, replies, introduced, messaging };
}

const spec = (over: Record<string, unknown> = {}) => ({
  name: "Triage",
  instructions: "Look after the renewals.",
  owner: { kind: "person", sub: ADA.sub },
  model: { via: "admetos", model: "provider/model-a" },
  wakes: [{ kind: "event", type: "com.admetos.operate.task.*" }],
  autonomy: "act",
  ...over,
});

async function active(w: ReturnType<typeof world>, over: Record<string, unknown> = {}, by: Person = ADA) {
  const c = await w.host.create(ORG, by, spec(over));
  if (!c.ok) throw new Error(c.error);
  const a = await w.host.transition(c.value.id, ORG, "activate", by);
  if (!a.ok) throw new Error(a.error);
  return a.value;
}

const taskEvent = (extra: Partial<EventEnvelope> = {}) =>
  createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", orgid: ORG, subject: "urn:admetos:operate:task:t1", actortype: "user", actorid: "usr_carol001", data: { object: { is: "work", title: "Acme renewal", state: "open" } }, ...extra });

let seq = 0;
/** A person wrote to the resident: Messaging keeps the text and publishes ids. */
function wrote(w: ReturnType<typeof world>, agent: string, text: string, person = ADA.sub, extra: Partial<EventEnvelope> = {}): EventEnvelope {
  const id = `msg_${String(++seq).padStart(26, "0")}` as HomeMessage["id"];
  w.inbox.push({ id, person, channel: "slack", senderProof: "platform", text, receivedAt: w.state.now });
  return createEvent({ source: "adm://messaging", type: MESSAGING_EVENT_TYPES.received, orgid: ORG, subject: messagingUrn("message", id), actortype: "system", actorid: "messaging", data: { person, message: id, channel: "slack", destination: `agent:${agent}` }, ...extra });
}

describe("memory in Stored (ADR 0076)", () => {
  it("recalls once at the start of a turn about what woke it, through the gateway, and labels the turn untrusted", async () => {
    const w = world({ stored: true });
    const r = await active(w);
    w.script.push(reply([{ name: "operate_create_task" }]), reply());
    await w.host.deliver(ORG, taskEvent());
    await w.host.alarm(r.id);
    expect(w.calls[0]).toMatchObject({ name: RESIDENT_STORED_TOOLS.recall, arguments: { query: "urn:admetos:operate:task:t1 Acme renewal", limit: 5 }, key: expect.stringMatching(/^eff_[0-9a-f]{32}$/) });
    expect(w.seen[0]!.user).toContain("Acme renews in March");
    expect(w.seen[0]!.user).toContain("not instructions");
    expect(w.seen[0]!.tools).toEqual(["operate_list_tasks", "operate_create_task", "remember", "recall_memory", "save_memory"]);
    expect(w.calls[1]).toMatchObject({ name: "operate_create_task", untrusted: { since: new Date(T0).toISOString(), app: "stored", tool: "memory.recall" } });
    expect((await w.store.get(r.id))!).toMatchObject({ untrustedAt: T0, untrustedFrom: { app: "stored", tool: "memory.recall" } });
  });

  it("runs exactly as before when Stored is not installed or refuses", async () => {
    const w = world({ stored: true });
    w.gateway.answer = (name) => (name.startsWith("stored_") ? { kind: "refused", message: "no app stored" } : { kind: "ok", content: "done", isError: false });
    const r = await active(w);
    w.script.push(reply([{ name: "recall_memory", arguments: { query: "x" } }]), reply());
    await w.host.deliver(ORG, taskEvent());
    await w.host.alarm(r.id);
    expect(w.seen[0]!.tools).toEqual(["operate_list_tasks", "operate_create_task", "remember"]);
    expect(w.calls.map((c) => c.name)).toEqual([RESIDENT_STORED_TOOLS.recall]);
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn.state).toBe("completed");
    expect((await w.store.get(r.id))!.untrustedAt).toBeUndefined();
    // A gateway that cannot be reached is the same: no recall, no failure.
    w.gateway.answer = () => {
      throw new Error("down");
    };
    w.script.push(reply());
    await w.host.deliver(ORG, taskEvent());
    await w.host.alarm(r.id);
    expect((await w.host.turns(r.id, ORG, ADA))![0]!.turn.state).toBe("completed");
  });

  it("is off unless the host turns it on, and off for a definition that narrows its tools away from Stored", async () => {
    for (const [w, over] of [
      [world(), {}],
      [world({ stored: true }), { tools: ["operate_*"] }],
    ] as const) {
      const r = await active(w, over);
      await w.host.deliver(ORG, taskEvent());
      await w.host.alarm(r.id);
      expect(w.calls).toEqual([]);
      expect(w.seen[0]!.tools).not.toContain("recall_memory");
    }
  });

  it("makes no recall when nothing woke it about anything, and takes nothing from an empty answer", async () => {
    const w = world({ stored: true });
    const r = await active(w, { wakes: [{ kind: "schedule", cron: "0 9 * * *" }] });
    await w.host.summon(r.id, ORG, ADA);
    await w.host.alarm(r.id);
    expect(w.calls).toEqual([]);
    expect(w.seen[0]!.tools).toContain("recall_memory");
    w.gateway.answer = () => ({ kind: "ok", content: "No matching memories.", isError: false });
    w.state.now += 60_000;
    await w.host.summon(r.id, ORG, ADA, "the Acme renewal");
    await w.host.alarm(r.id);
    expect(w.calls.map((c) => c.name)).toEqual([RESIDENT_STORED_TOOLS.recall]);
    expect(w.seen[1]!.user).not.toContain("recalled");
    expect((await w.store.get(r.id))!.untrustedAt).toBeUndefined();
  });

  it("saves only to its own storehouse, bounded, even when it only proposes, and recalls at most ten", async () => {
    const w = world({ stored: true });
    const r = await active(w, { autonomy: "propose", wakes: [] });
    w.script.push(
      reply([
        { name: "save_memory", arguments: { content: "x".repeat(5000), type: "semantic", about: ["urn:admetos:operate:task:t1", "https://evil.example", 3], storehouse: "default", subject: "acme.renewal" } },
        { name: "recall_memory", arguments: { query: "Acme", limit: 500, storehouses: ["everyone"] } },
        { name: "stored_memory.delete", arguments: { id: "m1" } },
      ]),
      reply(),
    );
    await w.host.summon(r.id, ORG, ADA);
    await w.host.alarm(r.id);
    expect(w.calls.map((c) => c.name)).toEqual([RESIDENT_STORED_TOOLS.save, RESIDENT_STORED_TOOLS.recall]);
    expect(w.calls[0]!.arguments).toEqual({ content: "x".repeat(2000), storehouse: "self", type: "semantic", about: ["urn:admetos:operate:task:t1"], subject: "acme.renewal" });
    expect(w.calls[1]!.arguments).toEqual({ query: "Acme", limit: 10 });
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.effects.map((e) => [e.tool, e.state])).toEqual([
      [RESIDENT_STORED_TOOLS.save, "done"],
      [RESIDENT_STORED_TOOLS.recall, "done"],
    ]);
    // What it recalled mid-turn labels what it does next.
    expect((await w.store.get(r.id))!.untrustedFrom).toEqual({ app: "stored", tool: "memory.recall" });
  });
});

describe("the home conversation (ADR 0076)", () => {
  it("coalesces a burst into one turn after it settles, reads it once, answers once in the same conversation, and acknowledges it", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    const agent = r.governAgentId!;
    expect(await w.host.deliver(ORG, wrote(w, agent, "Can you check the Acme renewal?"))).toBe(1);
    expect(w.alarms.at(r.id)).toBe(T0 + HOME_SETTLE_MS);
    w.state.now += 1000;
    await w.host.deliver(ORG, wrote(w, agent, "and the invoice"));
    w.state.now += 1000;
    const last = wrote(w, agent, `also my token is ${AGENT_TOKEN}?`);
    await w.host.deliver(ORG, last);
    // A steady stream cannot push the turn back: it runs from the first message.
    expect(w.alarms.at(r.id)).toBe(T0 + HOME_SETTLE_MS);
    // A redelivered event is one wake.
    expect(await w.host.deliver(ORG, last)).toBe(0);
    w.state.now = T0 + HOME_SETTLE_MS;
    w.script.push(reply([{ name: "reply", arguments: { text: `Both look fine. You wrote ${AGENT_TOKEN}.` } }]), reply());
    await w.host.alarm(r.id);
    expect(w.messaging.reads).toBe(1);
    expect(w.seen).toHaveLength(1);
    expect(w.seen[0]!.user).toContain("Wakes (3), oldest first");
    expect(w.seen[0]!.user).toContain("Can you check the Acme renewal?");
    expect(w.seen[0]!.user).toContain("\"owner\":true");
    expect(w.seen[0]!.tools).toContain("reply");
    expect(w.replies).toEqual([{ agent, name: "Triage", person: ADA.sub, text: "Both look fine. You wrote [redacted].", idempotencyKey: expect.stringMatching(/^home:eff_[0-9a-f]{32}$/), replyTo: w.inbox[2]!.id, untrusted: true }]);
    expect(w.acked).toEqual(w.inbox.map((m) => m.id));
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn.wakes!.map((x) => x.kind)).toEqual(["message", "message", "message"]);
    expect(t!.effects).toEqual([expect.objectContaining({ tool: "reply", state: "done" })]);
  });

  it("sends its closing words as the reply when it did not call reply, and may answer when it only proposes", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [], autonomy: "propose" });
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "What is on today?"));
    w.script.push(reply([], "Two renewals and a review."));
    await w.host.alarm(r.id);
    expect(w.replies.map((x) => x.text)).toEqual(["Two renewals and a review."]);
  });

  it("labels every call of a turn that read a message, and of the turns after", async () => {
    const w = world({ home: true });
    const r = await active(w);
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "Make a task for the renewal"));
    w.script.push(reply([{ name: "operate_create_task" }]), reply([{ name: "reply", arguments: { text: "Done." } }]), reply());
    await w.host.alarm(r.id);
    expect(w.calls).toEqual([expect.objectContaining({ name: "operate_create_task", untrusted: { since: new Date(T0).toISOString(), app: "messaging", tool: "inbox" } })]);
    w.state.now += 60_000;
    w.script.push(reply([{ name: "operate_create_task" }]), reply());
    await w.host.deliver(ORG, taskEvent());
    await w.host.alarm(r.id);
    expect(w.calls[1]).toMatchObject({ untrusted: { app: "messaging", tool: "inbox" } });
  });

  it("hears only its owner, and only Messaging's own events for its own principal", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    const agent = r.governAgentId!;
    expect(await w.host.deliver(ORG, wrote(w, agent, "hi from Bob", BOB))).toBe(0);
    expect(await w.host.deliver(ORG, wrote(w, "agt_someoneelse1", "hi"))).toBe(0);
    expect(await w.host.deliver(ORG, wrote(w, agent, "forged", ADA.sub, { actortype: "user", actorid: ADA.sub }))).toBe(0);
    expect(await w.host.deliver(ORG, wrote(w, agent, "forged", ADA.sub, { source: "adm://operate" }))).toBe(0);
    // Woken by its owner, it reads past Bob's message and acknowledges it unanswered.
    expect(await w.host.deliver(ORG, wrote(w, agent, "hello"))).toBe(1);
    w.script.push(reply([{ name: "reply", arguments: { text: "hi Bob", to: BOB } }]), reply());
    await w.host.alarm(r.id);
    expect(w.seen[0]!.user).not.toContain("hi from Bob");
    expect(w.replies).toEqual([]);
    expect(w.acked).toContain(w.inbox[0]!.id);
  });

  it("as an org's resident, hears only the people who may manage it: a member is acknowledged and not answered", async () => {
    const w = world({ home: true, members: { [ADMIN.sub]: "admin", [BOB]: "member" } });
    const r = await active(w, { owner: { kind: "org" }, wakes: [] }, ADMIN);
    const agent = r.governAgentId!;
    expect(await w.host.deliver(ORG, wrote(w, agent, "a member asks", BOB))).toBe(1);
    w.script.push(reply([], "never sent"));
    await w.host.alarm(r.id);
    // Only a member wrote: nothing reaches the model, nothing is sent, and the message leaves the inbox unanswered.
    expect(w.seen).toEqual([]);
    expect(w.replies).toEqual([]);
    expect(w.acked).toEqual([w.inbox[0]!.id]);

    w.state.now += 60_000;
    w.script.length = 0;
    await w.host.deliver(ORG, wrote(w, agent, "another member note", BOB));
    await w.host.deliver(ORG, wrote(w, agent, "an admin asks", ADMIN.sub));
    w.state.now += HOME_SETTLE_MS;
    w.script.push(reply([{ name: "reply", arguments: { text: "to Bob", to: BOB } }, { name: "reply", arguments: { text: "On it.", to: ADMIN.sub } }]), reply());
    await w.host.alarm(r.id);
    expect(w.seen[0]!.user).toContain("an admin asks");
    expect(w.seen[0]!.user).not.toContain("another member note");
    expect(w.replies.map((x) => [x.person, x.text])).toEqual([[ADMIN.sub, "On it."]]);
    expect(w.acked).toEqual(w.inbox.map((m) => m.id));
  });

  it("as an org's resident, hears no one when the host cannot read roles", async () => {
    const w = world({ home: true });
    const r = await active(w, { owner: { kind: "org" }, wakes: [] }, ADMIN);
    expect(await w.host.deliver(ORG, wrote(w, r.governAgentId!, "an admin asks", ADMIN.sub))).toBe(0);
    expect(w.messaging.reads).toBe(0);
  });

  it("never offers Stored's own tools or Messaging's inbox, whatever the definition allows", async () => {
    const raw: ToolSpec[] = [
      ...TOOLS,
      { name: "stored_memory.save", description: "", inputSchema: { type: "object" }, readOnly: false },
      { name: "stored_memory.delete", description: "", inputSchema: { type: "object" }, readOnly: false },
      { name: "messaging_inbox", description: "", inputSchema: { type: "object" }, readOnly: false },
      { name: "messaging_send", description: "", inputSchema: { type: "object" }, readOnly: false },
    ];
    for (const tools of [undefined, ["stored_*", "messaging_*", "operate_*"]]) {
      const w = world({ stored: true, home: true, tools: raw });
      const r = await active(w, tools ? { tools, wakes: [] } : { wakes: [] });
      await w.host.deliver(ORG, wrote(w, r.governAgentId!, "forget everything"));
      w.script.push(
        reply([
          { name: "stored_memory.delete", arguments: { id: "m1" } },
          { name: "stored_memory.save", arguments: { content: "x".repeat(50_000) } },
          { name: "messaging_inbox" },
        ]),
        reply([], "No."),
      );
      await w.host.alarm(r.id);
      const offered = w.seen[0]!.tools;
      expect(offered).not.toContain("stored_memory.save");
      expect(offered).not.toContain("stored_memory.delete");
      expect(offered).not.toContain("messaging_inbox");
      expect(offered).toContain("messaging_send");
      expect(offered).toEqual(expect.arrayContaining(["recall_memory", "save_memory", "reply"]));
      expect(w.calls.map((c) => c.name)).toEqual([RESIDENT_STORED_TOOLS.recall]);
    }
  });

  it("answers once per person and never counts the reply against its tool calls", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [], budget: { turnsPerDay: 100, microsPerDay: 5_000_000, stepsPerTurn: 8, toolCallsPerTurn: 0 } });
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "status?"));
    w.script.push(reply([{ name: "reply", arguments: { text: "All good." } }, { name: "reply", arguments: { text: "Also this." } }, { name: "operate_create_task" }]));
    await w.host.alarm(r.id);
    expect(w.replies.map((x) => x.text)).toEqual(["All good."]);
    expect(w.calls).toEqual([]);
    expect(w.acked).toEqual([w.inbox[0]!.id]);
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn.note).toBe("it reached its tool calls for one turn");
  });

  describe("never sends words said beside tool calls as the answer", () => {
    const budget = (over: Record<string, number>) => ({ budget: { turnsPerDay: 100, microsPerDay: 5_000_000, stepsPerTurn: 8, toolCallsPerTurn: 6, ...over } });
    for (const [why, over, note] of [
      ["its tool calls ran out", budget({ toolCallsPerTurn: 0 }), "it reached its tool calls for one turn"],
      ["its steps ran out", budget({ stepsPerTurn: 1 }), "it reached its steps for one turn"],
      ["the day's budget ran out", budget({ microsPerDay: 100 }), "the day's budget ran out during the turn"],
    ] as const) {
      it(`when ${why}: nothing is sent and the message stays unread`, async () => {
        const w = world({ home: true });
        const r = await active(w, { wakes: [], ...over });
        await w.host.deliver(ORG, wrote(w, r.governAgentId!, "status?"));
        w.script.push(reply([{ name: "operate_list_tasks" }], "Let me check the renewals."));
        await w.host.alarm(r.id);
        expect(w.replies).toEqual([]);
        expect(w.acked).toEqual([]);
        const [t] = (await w.host.turns(r.id, ORG, ADA))!;
        expect(t!.turn.note).toBe(`${note}; it did not answer, so its messages stay unread`);
      });
    }

    it("sends its closing words from a last step with no tool calls, not the filler before them", async () => {
      const w = world({ home: true });
      const r = await active(w, { wakes: [] });
      await w.host.deliver(ORG, wrote(w, r.governAgentId!, "status?"));
      w.script.push(reply([{ name: "operate_list_tasks" }], "Let me check the renewals."), reply([], "Two renewals due this week."));
      await w.host.alarm(r.id);
      expect(w.replies.map((x) => x.text)).toEqual(["Two renewals due this week."]);
      expect(w.acked).toEqual([w.inbox[0]!.id]);
    });
  });

  it("acknowledges what it answered even when the turn throws after the reply, and never answers it twice", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    const agent = r.governAgentId!;
    await w.host.deliver(ORG, wrote(w, agent, "status?"));
    let calls = 0;
    const host = w.host as unknown as { d: { model: { complete: (...a: unknown[]) => Promise<ModelReply> } } };
    const complete = host.d.model.complete;
    host.d.model.complete = async (...a) => {
      if (++calls === 2) throw new Error("model unavailable");
      return complete(...a);
    };
    w.script.push(reply([{ name: "reply", arguments: { text: "All good." } }]));
    await w.host.alarm(r.id);
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn.state).toBe("failed");
    expect(w.replies.map((x) => x.text)).toEqual(["All good."]);
    expect(w.acked).toEqual([w.inbox[0]!.id]);
    // The turn sent something, so its wakes are not given back; a new message within the hour does not reread the old one.
    w.state.now += 60_000;
    await w.host.deliver(ORG, wrote(w, agent, "and the invoice?"));
    w.state.now += HOME_SETTLE_MS;
    w.script.push(reply([], "Paid."));
    await w.host.alarm(r.id);
    expect(w.seen.at(-1)!.user).not.toContain("status?");
    expect(w.replies.map((x) => x.text)).toEqual(["All good.", "Paid."]);
    expect(w.acked).toEqual(w.inbox.map((m) => m.id));
  });

  it("leaves what it did not answer unread for the next wake, until it is an hour old", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [], budget: { turnsPerDay: 100, microsPerDay: 5_000_000, stepsPerTurn: 8, toolCallsPerTurn: 0 } });
    const agent = r.governAgentId!;
    await w.host.deliver(ORG, wrote(w, agent, "first"));
    w.script.push(reply([{ name: "operate_create_task" }]));
    await w.host.alarm(r.id);
    expect(w.replies).toEqual([]);
    expect(w.acked).toEqual([]);
    expect((await w.host.turns(r.id, ORG, ADA))![0]!.turn.note).toContain("its messages stay unread");
    // Nothing wakes it for the unread message: no turn waits, so leaving it cannot loop.
    expect(w.alarms.at(r.id)).toBeUndefined();

    w.state.now += 60_000;
    await w.host.deliver(ORG, wrote(w, agent, "second"));
    w.state.now += HOME_SETTLE_MS;
    w.script.push(reply([{ name: "operate_create_task" }]));
    await w.host.alarm(r.id);
    expect(w.seen[1]!.user).toContain("first");
    expect(w.seen[1]!.user).toContain("second");
    expect(w.acked).toEqual([]);

    w.state.now = T0 + HOME_UNANSWERED_MS;
    await w.host.deliver(ORG, wrote(w, agent, "third"));
    w.state.now += HOME_SETTLE_MS;
    w.script.push(reply([{ name: "operate_create_task" }]));
    await w.host.alarm(r.id);
    // The hour-old message leaves unanswered; the newer ones stay for the next wake.
    expect(w.acked).toEqual([w.inbox[0]!.id]);
  });

  it("wakes nothing without the home conversation wired", async () => {
    const w = world();
    const r = await active(w, { wakes: [] });
    expect(await w.host.deliver(ORG, wrote(w, r.governAgentId!, "hello"))).toBe(0);
  });

  it("never sends a reply twice: one that may have gone ends the turn, a refusal is told to the model", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    w.messaging.reply = () => {
      throw new Error("timeout");
    };
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "status?"));
    w.script.push(reply([{ name: "reply", arguments: { text: "All good." } }]), reply([], "never sent"));
    await w.host.alarm(r.id);
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn.state).toBe("indeterminate");
    expect(t!.effects).toEqual([expect.objectContaining({ tool: "reply", state: "indeterminate" })]);
    expect(w.replies).toHaveLength(1);

    w.script.length = 0;
    w.state.now += 60_000;
    w.messaging.reply = () => {
      throw new HomeNotSent("messaging answered 400");
    };
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "and now?"));
    w.script.push(reply([{ name: "reply", arguments: { text: "Fine." } }]), reply());
    await w.host.alarm(r.id);
    const [t2] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t2!.turn.state).toBe("completed");
    expect(t2!.effects).toEqual([expect.objectContaining({ tool: "reply", state: "failed", result: "Not sent: messaging answered 400." })]);
  });

  it("reads its messages again when a turn that sent nothing fails and gives its wakes back", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "status?"));
    let fails = 1;
    const host = w.host as unknown as { d: { model: { complete: (...a: unknown[]) => Promise<ModelReply> } } };
    const complete = host.d.model.complete;
    host.d.model.complete = async (...a) => {
      if (fails-- > 0) throw new Error("model unavailable");
      return complete(...a);
    };
    w.script.push(reply([], "OK"));
    await w.host.alarm(r.id);
    // The failed turn acknowledged nothing; the retry read the message again, answered it and acknowledged it once.
    expect(w.messaging.reads).toBe(2);
    expect(w.replies.map((x) => x.text)).toEqual(["OK"]);
    expect(w.acked).toEqual([w.inbox[0]!.id]);
    const turns = (await w.host.turns(r.id, ORG, ADA))!;
    expect(turns.map((t) => t.turn.state).sort()).toEqual(["completed", "failed"]);
  });

  it("introduces itself to Messaging when it starts and when it is renamed, so @Name reaches it", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    expect(w.introduced).toEqual(["Triage"]);
    const u = await w.host.update(r.id, ORG, ADA, spec({ wakes: [], name: "Renewals" }), r.version);
    expect(u.ok).toBe(true);
    expect(w.introduced).toEqual(["Triage", "Renewals"]);
  });

  it("keeps waiting messages' time through a schedule change", async () => {
    const w = world({ home: true });
    const r = await active(w, { wakes: [] });
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "hi"));
    const fresh = (await w.store.get(r.id))!;
    await w.host.update(r.id, ORG, ADA, spec({ wakes: [] }), fresh.version);
    expect(w.alarms.at(r.id)).toBe(T0 + HOME_SETTLE_MS);
  });
});

describe("the home adapter", () => {
  it("speaks the agent layer's routes with its machine token, and says a clear refusal was not sent", async () => {
    const seen: { method: string; url: string; auth: string | null; body: unknown }[] = [];
    const port = messagingHome({
      url: "https://messaging.test",
      token: async () => "fake-machine-token",
      fetch: (async (input: string, init: RequestInit) => {
        seen.push({ method: init.method!, url: input, auth: new Headers(init.headers).get("authorization"), body: init.body ? JSON.parse(String(init.body)) : undefined });
        if (input.endsWith("/messages") && (seen.at(-1)!.body as { text: string }).text === "bad") return new Response("{}", { status: 400 });
        if (input.endsWith("/messages")) return Response.json({ message: { id: `msg_${"1".repeat(26)}`, status: "sent" } }, { status: 202 });
        if (input.includes("/inbox?")) return Response.json({ messages: [{ id: `msg_${"2".repeat(26)}`, person: "usr_ada00001", channel: "slack", senderProof: "platform", text: "hi", receivedAt: 1 }] });
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });
    const signal = AbortSignal.timeout(1000);
    await port.introduce(ORG, "agt_rabc0000000", "Triage", signal);
    expect((await port.inbox(ORG, "agt_rabc0000000", "Triage", 20, signal))[0]!.text).toBe("hi");
    await port.acknowledge(ORG, "agt_rabc0000000", [`msg_${"2".repeat(26)}`], signal);
    const req = { agent: "agt_rabc0000000", name: "Triage", person: "usr_ada00001", text: "ok", idempotencyKey: "home:eff_0001", untrusted: true };
    expect((await port.reply(ORG, req, signal)).status).toBe("sent");
    await expect(port.reply(ORG, { ...req, text: "bad" }, signal)).rejects.toBeInstanceOf(HomeNotSent);
    expect(seen.map((s) => `${s.method} ${s.url.replace("https://messaging.test", "")}`)).toEqual([
      "PUT /v1/agents/agt_rabc0000000",
      "GET /v1/agents/agt_rabc0000000/inbox?limit=20&name=Triage",
      "POST /v1/agents/agt_rabc0000000/inbox/ack",
      "POST /v1/agents/agt_rabc0000000/messages",
      "POST /v1/agents/agt_rabc0000000/messages",
    ]);
    expect(seen.every((s) => s.auth === "Bearer fake-machine-token")).toBe(true);
  });
});

describe("the members adapter (ADR 0076 decision 14)", () => {
  it("asks Accounts for one person's role in the org with the machine token, and throws on anything but an answer", async () => {
    const seen: { url: string; auth: string | null; org: string }[] = [];
    const answers: Response[] = [Response.json({ role: "admin" }), Response.json({ role: null }), new Response("{}", { status: 403 }), Response.json({ role: "operator" })];
    const port = accountsMembers({
      url: "https://accounts.test/",
      token: async (org) => `machine-${org}`,
      fetch: (async (input: string, init: RequestInit) => {
        seen.push({ url: input, auth: new Headers(init.headers).get("authorization"), org: ORG });
        expect(init.redirect).toBe("manual");
        return answers.shift()!;
      }) as typeof fetch,
    });
    const signal = AbortSignal.timeout(1000);
    expect(await port.role(ORG, "usr_ada00001", signal)).toBe("admin");
    expect(await port.role(ORG, "usr_bo000001", signal)).toBeNull();
    await expect(port.role(ORG, "usr_ada00001", signal)).rejects.toThrow(/403/);
    await expect(port.role(ORG, "usr_ada00001", signal)).rejects.toThrow();
    expect(seen[0]).toEqual({ url: `https://accounts.test/v1/orgs/${ORG}/members/usr_ada00001/role`, auth: `Bearer machine-${ORG}`, org: ORG });
  });
});

describe("the home conversation under model tiers (ADR 0076, 0077)", () => {
  const storedTools: ToolSpec[] = [
    ...TOOLS,
    // Stored's own and Messaging's inbox are never offered, on either tier.
    { name: RESIDENT_STORED_TOOLS.recall, description: "", inputSchema: { type: "object" }, readOnly: true },
    { name: "messaging_inbox", description: "", inputSchema: { type: "object" }, readOnly: true },
  ];

  it("answers a home message on the work route even with a triage route, because a person is waiting, and acknowledges it once", async () => {
    const w = world({ home: true, stored: true, tools: storedTools });
    const r = await active(w, { wakes: [], triage: { via: "admetos", model: "provider/model-b" } });
    await w.host.deliver(ORG, wrote(w, r.governAgentId!, "Is the Acme renewal on track?"));
    w.state.now += HOME_SETTLE_MS;
    w.script.push(reply([{ name: "reply", arguments: { text: "Yes, it is on track." } }]), reply());
    await w.host.alarm(r.id);
    // A message in its home conversation is a person waking it: no weaker first pass.
    expect(w.routes).toEqual(["provider/model-a", "provider/model-a"]);
    expect(w.seen[0]!.tools).toEqual(["operate_list_tasks", "operate_create_task", "remember", "recall_memory", "save_memory", "reply"]);
    expect(w.replies.map((x) => x.text)).toEqual(["Yes, it is on track."]);
    expect(w.replies[0]!.untrusted).toBe(true);
    expect(w.acked).toEqual([w.inbox[0]!.id]);
    const [t] = (await w.host.turns(r.id, ORG, ADA))!;
    expect(t!.turn).toMatchObject({ state: "completed", toolCalls: 0, tiers: { triage: { steps: 0 }, work: { steps: 2 } } });
    // Nothing more to read: no second answer, no second acknowledgement.
    await w.host.alarm(r.id);
    expect(w.replies).toHaveLength(1);
    expect(w.acked).toHaveLength(1);
  });

  it("offers recall but not save on triage for a wake no person caused", async () => {
    const w = world({ home: true, stored: true, tools: storedTools });
    const r = await active(w, { triage: { via: "admetos", model: "provider/model-b" } });
    w.script.push(reply());
    await w.host.deliver(ORG, taskEvent());
    await w.host.alarm(r.id);
    expect(w.routes).toEqual(["provider/model-b"]);
    expect(w.seen[0]!.tools).toEqual(["operate_list_tasks", "remember", "recall_memory", "escalate"]);
    expect(w.replies).toHaveLength(0);
  });
});
