/// <reference path="../../../apps/billing/test/node-shims.d.ts" />
import { expect, it } from "vitest";
import { RESIDENTS_APP } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { productMeter, type MeterPlan, type MeterCheck } from "@admetos/sdk/meter";
import { AGENT, ORG_A, token, harness } from "../../../apps/billing/test/harness.js";
import { sweepExpired } from "../../../apps/billing/src/wallet.js";
import { memoryAlarms, memoryFloor, memoryStore, ResidentHost, type Person, type TurnRecord } from "../src/index.js";
import { meteredWallet } from "../src/meter.js";

const ada: Person = { kind: "person", sub: "usr_ada00001", role: "member" };
const issuer = { orgId: ORG_A, appId: RESIDENTS_APP, agentId: AGENT };
const body = { org: ORG_A, agentId: AGENT, idempotencyKey: "turn:test", micros: 5000 };
const budget = { turnsPerDay: 10, stepsPerTurn: 6, toolCallsPerTurn: 6, microsPerDay: 5000 };
const model = "anthropic/claude-sonnet";

async function trial(
  opts: {
    fund?: number;
    reflect?: boolean;
    lose?: string;
    stall?: boolean;
    zero?: boolean;
    tokens?: number;
    price?: number;
  } = {}
) {
  const local = harness({ x402: null, facilitator: null, card: null });
  if (opts.fund !== 0) await local.fund(ORG_A, opts.fund ?? 12);
  const machine = await token({ app: RESIDENTS_APP, orgId: ORG_A, scope: "wallet:charge" });
  const journal = new Map<string, MeterPlan>(),
    calls: string[] = [];
  const actions = () => [...journal.values()].map((p) => p.request.action.kind);
  const key = (plan: MeterPlan) =>
    plan.request.action.kind === "release" ? "close." + plan.request.action.holdId : plan.request.action.idempotencyKey;
  const control = {
    allowed: true,
    save: true,
    lose: opts.lose,
    stall: opts.stall,
    models: 0,
    throwModel: false,
    price: { input: opts.price ?? 1_000_000, output: 2_000_000 },
    provider: async () => {},
    beforeCall: async (_kind: string) => {},
    delayed: undefined as undefined | (() => Promise<void>),
  };
  const host = {
    ...issuer,
    baseUrl: "https://billing.example.org",
    token: () => machine,
    grant: { installationId: "agents-column", revision: 5 },
    now: () => local.state.clock,
    save(plan: MeterPlan) {
      if (!control.save) return false;
      if (!journal.has(key(plan))) journal.set(key(plan), plan);
      return JSON.stringify(journal.get(key(plan))) === JSON.stringify(plan);
    },
    authorize({ mode, plan }: MeterCheck) {
      return (
        control.allowed &&
        plan.request.agentId === AGENT &&
        plan.request.orgId === ORG_A &&
        (mode === "inspect" || JSON.stringify(journal.get(key(plan))) === JSON.stringify(plan))
      );
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input),
        path = new URL(url).pathname;
      const action = JSON.parse(String(init!.body)).action;
      const kind = path.split("/").pop() + "." + action.kind;
      calls.push(kind);
      await control.beforeCall(kind);
      if (control.stall && kind === "submit.capture") {
        control.delayed = async () => {
          const result = await local.app.request(url, init);
          expect(result.status).toBe(201);
          await result.body?.cancel();
        };
        throw new Error("not yet delivered");
      }
      const reply = await local.app.request(url, init);
      if (control.lose === kind && reply.ok) {
        control.lose = undefined;
        await reply.body?.cancel();
        throw new Error("dropped reply");
      }
      return reply;
    }) as typeof fetch,
  };
  const store = memoryStore(),
    wallet = meteredWallet(host);
  let ids = 0;
  const runtime = () =>
    new ResidentHost({
      store,
      wallet,
      floor: memoryFloor(),
      alarms: memoryAlarms(),
      clock: host.now,
      prices: { [model]: control.price },
      newId: () => "res_" + String(++ids).padStart(26, "0"),
      principals: { provision: async () => ({ agentId: AGENT }), token: async () => "local" },
      bus: { publish: async () => {} },
      gateway: {
        listTools: async () => [
          { name: "operate_list_tasks", description: "", inputSchema: { type: "object" }, readOnly: true },
        ],
        call: async () => ({ kind: "ok", isError: false, content: "ok" }),
      },
      model: {
        complete: async () => {
          control.models++;
          await control.provider();
          if (control.throwModel) throw new Error("provider unavailable");
          const work = opts.reflect && control.models === 1;
          return {
            text: work ? "" : "Finished",
            toolCalls: work ? [1, 2, 3].map((n) => ({ id: "c" + n, name: "operate_list_tasks", arguments: {} })) : [],
            usage: { inputTokens: opts.zero ? 0 : (opts.tokens ?? 300), outputTokens: opts.zero ? 0 : 50 },
          };
        },
      },
    });
  const r = runtime();
  const created = await r.create(ORG_A, ada, {
    name: "Report",
    instructions: "Read rows.",
    owner: { kind: "person", sub: ada.sub },
    model: { via: "admetos", model },
    wakes: [{ kind: "event", type: "com.admetos.operate.task.*" }],
    autonomy: "act",
    budget,
    ...(opts.reflect ? { reflect: true } : {}),
  });
  if (!created.ok) throw new Error(created.error);
  const id = created.value.id;
  const active = await r.transition(id, ORG_A, "activate", ada);
  if (!active.ok) throw new Error(active.error);
  const event = createEvent({
    source: "adm://operate",
    type: "com.admetos.operate.task.created",
    orgid: ORG_A,
    subject: "urn:admetos:operate:task:t1",
    actortype: "user",
    actorid: ada.sub,
    data: {},
  });
  const turn = async () => (await store.turns(id, 2))[0]!;
  const run = async () => {
    expect(await r.deliver(ORG_A, event)).toBe(1);
    expect(await r.runOne(id)).toBe(true);
    return turn();
  };
  return {
    local,
    host,
    wallet,
    control,
    calls,
    actions,
    store,
    run,
    runtime,
    id,
    journal,
    turn,
    totals: () => local.invariants(ORG_A),
    again: () => r.deliver(ORG_A, event),
  };
}

it("captures one step once after delivery loss and uses a current read before work", async () => {
  const t = await trial({ lose: "submit.capture" });
  const turn = await t.run();
  expect(t.control.models).toBe(1);
  expect(turn).toMatchObject({
    state: "completed",
    steps: 1,
    micros: 400,
    meter: { phase: "accounted", micros: 400, agentId: AGENT },
  });
  expect(t.calls).toEqual(["submit.hold", "inspect.release", "submit.capture", "inspect.capture", "submit.release"]);
  expect(t.actions()).toEqual(["hold", "capture", "release"]);
  expect(t.totals()).toMatchObject({ balance: 11600, held: 0, openHeld: 0, lines: 4 });
  expect(await t.again()).toBe(0);
});

it("checks a reservation before every step and reflection, and preserves each exact capture", async () => {
  const t = await trial({ reflect: true });
  const turn = await t.run();
  expect(turn).toMatchObject({
    state: "completed",
    steps: 3,
    micros: 1200,
    meter: { phase: "accounted", key: "turn:" + turn.id + ":reflect" },
  });
  expect(t.actions()).toEqual(["hold", "capture", "capture", "capture", "release"]);
  expect(t.calls.filter((k) => k === "inspect.release")).toHaveLength(3);
  expect(t.totals()).toMatchObject({ balance: 10800, held: 0, openHeld: 0, lines: 6 });
  const ids = new Set<string>();
  for (const plan of t.journal.values())
    if (plan.request.action.kind === "capture") {
      const observed = await productMeter(t.host).inspect(plan);
      if (observed.state !== "recorded" || observed.kind !== "capture") throw new Error("missing receipt");
      ids.add(observed.entry.id);
      expect(observed.hold.capturedMicros).toBe(1200);
    }
  expect(ids.size).toBe(3);
});

it("fences late delivery of a charge, then reads it without returning the work to the queue", async () => {
  const t = await trial({ stall: true });
  const turn = await t.run();
  expect(turn).toMatchObject({ state: "indeterminate", steps: 1, micros: 400, meter: { phase: "capturing", micros: 400 } });
  expect(t.calls).toEqual(["submit.hold", "inspect.release", "submit.capture", "inspect.capture"]);
  expect(t.totals()).toMatchObject({ balance: 12000, held: 5000, openHeld: 5000 });
  expect(await t.store.get(t.id)).toMatchObject({ pending: [], microsToday: 400 });
  expect(await t.again()).toBe(0);
  await t.control.delayed!();
  const meter = productMeter(t.host);
  const saved = meter.restore(JSON.parse(JSON.stringify(t.journal.get(turn.meter!.key))));
  expect(await meter.inspect(saved)).toMatchObject({ state: "recorded", kind: "capture", entry: { micros: 400 } });
  expect(t.totals()).toMatchObject({ balance: 11600, held: 4600, openHeld: 4600 });
  await t.wallet.release({ org: ORG_A, holdId: turn.holdId! });
  expect(t.totals()).toMatchObject({ balance: 11600, held: 0, openHeld: 0, lines: 4 });
  expect(t.control.models).toBe(1);
});

it.each(["calling", "capturing", "accounted"] as const)(
  "recovers from durable %s without starting another model",
  async (phase) => {
    const t = await trial();
    let recovered = false;
    const finish = async () => {
      const turn = await t.turn();
      expect(turn.meter?.phase).toBe(phase);
      recovered = await t.runtime().recover(t.id, true);
    };
    if (phase === "calling") t.control.provider = finish;
    else if (phase === "capturing")
      t.control.beforeCall = async (kind) => {
        if (kind === "submit.capture") await finish();
      };
    else {
      const save = t.store.putTurn;
      t.store.putTurn = async (row) => {
        const result = await save(row);
        if (result && row.meter?.phase === "accounted") await finish();
        return result;
      };
    }
    const turn = await t.run();
    expect(recovered).toBe(true);
    expect(turn).toMatchObject({ state: "indeterminate", meter: { phase } });
    expect(t.control.models).toBe(1);
    expect(await t.store.get(t.id)).toMatchObject({ pending: [], microsToday: phase === "calling" ? 0 : 400 });
    expect(t.totals()).toMatchObject({
      balance: phase === "calling" ? 12000 : 11600,
      held: phase === "calling" ? 5000 : phase === "capturing" ? 4600 : 0,
    });
    expect(t.calls.includes("submit.release")).toBe(phase === "accounted");
    t.local.state.clock += 1000_000;
    await sweepExpired(t.local.d1, t.local.state.clock);
    expect(t.totals().held).toBe(0);
    expect(await t.again()).toBe(0);
  }
);

it("keeps a provider failure pending and rejects stale progress that would erase the checkpoint", async () => {
  const t = await trial();
  let saved!: TurnRecord;
  const put = t.store.putTurn;
  t.store.putTurn = async (row) => {
    if (row.holdId && !row.meter) saved = structuredClone(row);
    return put(row);
  };
  const checks: boolean[] = [];
  t.control.provider = async () => {
    const step = await t.turn();
    checks.push(
      await put(saved),
      await put(step),
      await put({ ...step, steps: 1, micros: 25, meter: { ...step.meter!, phase: "accounted", micros: 25 } })
    );
  };
  t.control.throwModel = true;
  const turn = await t.run();
  expect(checks).toEqual([false, false, false]);
  expect(turn).toMatchObject({ state: "indeterminate", meter: { phase: "calling" } });
  expect(await t.store.get(t.id)).toMatchObject({ pending: [] });
  expect(t.totals().held).toBe(5000);
  expect(t.control.models).toBe(1);
});

it("refuses old, repeated, mismatched and expired reservations", async () => {
  const t = await trial();
  const first = await t.wallet.hold(body);
  if (!("id" in first)) throw new Error("no hold");
  await expect(t.wallet.hold(body)).resolves.toHaveProperty("refused");
  await expect(t.wallet.hold({ ...body, agentId: undefined })).resolves.toHaveProperty("refused");
  await expect(t.wallet.hold({ ...body, agentId: "agt_00000002" })).resolves.toHaveProperty("refused");
  await expect(t.wallet.hold({ ...body, org: "other" })).resolves.toHaveProperty("refused");
  expect(t.calls).toEqual(["submit.hold", "submit.hold"]);
  const view = { org: ORG_A, agentId: AGENT, holdId: first.id, spentMicros: 0, signal: new AbortController().signal };
  expect(await t.wallet.checkHold!(view)).toBe(true);
  expect(await t.wallet.checkHold!({ ...view, spentMicros: 30 })).toBe(false);
  t.local.state.clock += 875_000;
  expect(await t.wallet.checkHold!(view)).toBe(false);
  t.local.state.clock += 30_000;
  expect(await t.wallet.checkHold!(view)).toBe(false);
  expect(t.totals().held).toBe(5000);
});

it("never starts paid work without the grant, journal entry, fresh response and capacity", async () => {
  for (const setup of ["refusal", "lost", "withdraw", "journal", "closing"]) {
    const t = await trial({ fund: setup === "refusal" ? 0 : 12, lose: setup === "lost" ? "submit.hold" : undefined });
    if (setup === "withdraw") t.control.allowed = false;
    if (setup === "journal") t.control.save = false;
    if (setup === "closing")
      t.control.beforeCall = async (k) => {
        if (k === "inspect.release") t.local.state.clock += 875_000;
      };
    await t.run();
    expect(t.control.models).toBe(0);
    expect(t.calls.includes("submit.capture")).toBe(false);
    expect((await t.store.get(t.id))?.pending).toEqual([]);
  }
});

it("accounts for a zero-cost step without issuing a capture", async () => {
  const t = await trial({ zero: true });
  expect(await t.run()).toMatchObject({ state: "completed", steps: 1, micros: 0, meter: { phase: "accounted", micros: 0 } });
  expect(t.calls).toEqual(["submit.hold", "inspect.release", "submit.release"]);
  expect(t.totals()).toMatchObject({ balance: 12000, held: 0 });
});

it("uses the price at dispatch and rounds up once after adding both token classes", async () => {
  const t = await trial({ price: 1000 });
  t.control.provider = async () => {
    t.control.price.input = 1_000_000;
  };
  expect(await t.run()).toMatchObject({ state: "completed", micros: 101 });
  expect(t.totals()).toMatchObject({ balance: 11899, held: 0 });
});

it("does not convert malformed usage, an unknown price or an overrun into another provider call", async () => {
  for (const tokens of [-1, 1.25, Number.NaN, Number.MAX_SAFE_INTEGER + 1, 9000]) {
    const t = await trial({ tokens });
    const turn = await t.run();
    expect(turn).toMatchObject({ state: "indeterminate", meter: { phase: tokens === 9000 ? "capturing" : "calling" } });
    expect(t.control.models).toBe(1);
    expect(await t.store.get(t.id)).toMatchObject({ pending: [] });
    expect(t.totals()).toMatchObject({ balance: 12000, held: 5000 });
  }
  const bad = await trial({ price: -1 });
  await bad.run();
  expect(bad.control.models).toBe(0);
  expect(bad.totals()).toMatchObject({ balance: 12000, held: 0 });
});
