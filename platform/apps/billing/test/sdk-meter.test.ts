import { expect, it } from "vitest";
import {
  MeterRequest,
  MeterReply,
  MeterRefusal,
  meterBinding,
  meterMatches,
  meterRefusalMatches,
} from "@admetos/contracts/meter";
import { sweepExpired } from "../src/wallet.js";
import { DEFAULT_BILLING_LIMITS } from "../src/limits.js";
import { AGENT, AGENT_2, ORG_A, ORG_B, harness, token } from "./harness.js";

const auth = () => token({ app: "operate", orgId: ORG_A, scope: "wallet:charge" });
const make = () => harness({ x402: null, card: null, facilitator: null });
const scope = { appId: "operate", orgId: ORG_A, agentId: AGENT };
const input = { idempotencyKey: "work.1", meter: "report.rows", micros: 700, quantity: "7" };

it("distinguishes a read from another submission after a refused debit", async () => {
  const { call, fund, invariants } = make();
  const machine = await auth();
  const usage = () => call("POST", "/v1/usage", machine, { ...input, agentId: AGENT });
  // The ordinary usage route records only writes that take effect.
  expect((await usage()).status).toBe(402);
  await fund(ORG_A, 1);
  expect(invariants(ORG_A)).toMatchObject({ balance: 1000, held: 0, lines: 1 });
  expect((await usage()).status).toBe(201);
  expect((await usage()).status).toBe(200);
  expect(invariants(ORG_A)).toMatchObject({ balance: 300, held: 0, lines: 2 });
});

it("observes the normalized request without a ledger grant or another write", async () => {
  const { call, fund, invariants } = make();
  const machine = await auth();
  const op = { meterVersion: 1, ...scope, action: { kind: "usage", ...input } };
  const inspect = () => call("POST", "/v1/meter/inspect", machine, op);
  const withAgent = { ...input, agentId: AGENT };
  expect((await call("POST", "/v1/usage", machine, withAgent)).status).toBe(402);
  await fund(ORG_A, 1);
  const before = await inspect();
  expect(before.status).toBe(200);
  expect(before.body.observation).toEqual({ state: "unseen" });
  expect(invariants(ORG_A).balance).toBe(1000);
  const applied = await call("POST", "/v1/usage", machine, withAgent);
  expect(applied.status).toBe(201);
  const after = await inspect();
  expect(after.status).toBe(200);
  expect(after.body.observation).toMatchObject({
    state: "recorded",
    kind: "usage",
    entry: { id: applied.body.entry.id },
  });
  expect(invariants(ORG_A)).toMatchObject({ balance: 300, held: 0, lines: 2 });
});

const usage = { kind: "usage", ...input };
const plan = (action: unknown, agentId: string | null = AGENT) => ({ meterVersion: 1, ...scope, agentId, action });

async function service() {
  const h = make();
  const machine = await auth();
  const read = async (action: unknown, mode: "inspect" | "submit" = "inspect", agentId: string | null = AGENT) => {
    const request = MeterRequest.parse(plan(action, agentId));
    const reply = await h.call("POST", "/v1/meter/" + mode, machine, request);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    if (reply.status < 300) {
      const body = MeterReply.parse(reply.body);
      expect(body.binding).toBe(await meterBinding(request));
      expect(meterMatches(request, body.observation)).toBe(true);
    } else if ([402, 403, 409].includes(reply.status)) {
      const refusal = MeterRefusal.parse(reply.body);
      expect(refusal.binding).toBe(await meterBinding(request));
      expect(meterRefusalMatches(request.action, refusal.error, reply.status)).toBe(true);
      expect(reply.headers.has("payment-required")).toBe(false);
    }
    return reply;
  };
  return {
    ...h,
    machine,
    inspect: (action: unknown, agentId?: string | null) => read(action, "inspect", agentId),
    submit: (action: unknown, agentId?: string | null) => read(action, "submit", agentId),
  };
}

it("matches credits, micros, exact quantity, actor and free text under one legacy key", async () => {
  const h = await service();
  await h.fund(ORG_A, 4);
  const original = { ...usage, micros: 1000, description: "one private job" };
  const before = h.invariants(ORG_A);
  expect((await h.inspect(original)).body.observation).toEqual({ state: "unseen" });
  const results = await Promise.all(Array.from({ length: 8 }, () => h.submit(original)));
  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  const success = results[0]!.body;
  expect(results.every((r) => r.status < 300 && r.body.observation.entry.id === success.observation.entry.id)).toBe(
    true
  );
  expect(JSON.stringify(success)).not.toMatch(/private job|balance|wallet|available|shortfall/i);
  const { kind, ...withoutKind } = original;
  const legacy = await h.call("POST", "/v1/usage", h.machine, { ...withoutKind, agentId: AGENT });
  expect(legacy.status).toBe(200);
  expect(legacy.body.entry.id).toEqual(success.observation.entry.id);
  expect((await h.inspect(original)).body).toEqual(success);
  const { micros, ...other } = original;
  for (const action of [
    { ...other, credits: 1 },
    { ...original, quantity: "7.0" },
    { ...original, description: "changed" },
    { ...original, meter: "report.alias" },
    { ...original, micros: micros - 1 },
    { kind: "hold", micros, idempotencyKey: input.idempotencyKey },
  ]) {
    expect((await h.inspect(action)).body.observation).toEqual({ state: "conflict" });
    expect((await h.submit(action)).body).toMatchObject({ error: "idempotency_conflict" });
  }
  expect((await h.inspect(original, AGENT_2)).body.observation).toEqual({ state: "conflict" });
  expect((await h.inspect(original, null)).body.observation).toEqual({ state: "conflict" });
  expect(h.invariants(ORG_A)).toMatchObject({ balance: before.balance - 1000, lines: before.lines + 1, held: 0 });
});

it("disambiguates two equal captures and the original hold after release", async () => {
  const h = await service();
  await h.fund(ORG_A, 8);
  const reserve = { kind: "hold", idempotencyKey: "turn", credits: 6, meter: "turn" };
  const opened = await h.submit(reserve);
  const holdId = opened.body.observation.hold.id;
  const legacy = await h.call("POST", "/v1/holds", h.machine, {
    idempotencyKey: "turn",
    credits: 6,
    meter: "turn",
    agentId: AGENT,
    ttlSeconds: 900,
  });
  expect(legacy.headers.get("idempotent-replayed")).toBe("true");
  expect(legacy.body.hold.id).toBe(holdId);
  expect((await h.inspect({ ...reserve, ttlSeconds: 901 })).body.observation.state).toBe("conflict");
  const a = { kind: "capture", holdId, idempotencyKey: "turn.1", micros: 1000, meter: "turn.model" };
  const b = { ...a, idempotencyKey: "turn.2" };
  const release = { kind: "release", holdId };
  expect((await h.submit(a, AGENT_2)).status).toBe(404);
  expect((await h.submit(release, null)).status).toBe(404);
  const paid = await h.submit(b);
  expect(paid.body.observation).toMatchObject({
    kind: "capture",
    entry: { micros: 1000 },
    hold: { capturedMicros: 1000 },
  });
  expect((await h.inspect(a)).body.observation).toEqual({ state: "unseen" });
  expect((await h.inspect(b, null)).body.observation).toEqual({ state: "conflict" });
  expect((await h.inspect({ ...b, final: true })).body.observation).toEqual({ state: "conflict" });
  expect((await h.inspect(release)).body.observation).toMatchObject({
    state: "current",
    hold: { state: "open", remainingMicros: 5000 },
  });
  const second = await h.call("POST", "/v1/holds/" + holdId + "/capture", h.machine, {
    idempotencyKey: "turn.1",
    micros: 1000,
    meter: "turn.model",
  });
  expect(second.status).toBe(201);
  const closed = await h.submit(release);
  expect(closed.body.observation).toMatchObject({
    state: "current",
    hold: { state: "released", capturedMicros: 2000, remainingMicros: 0 },
  });
  expect((await h.inspect(release)).body).toEqual(closed.body);
  const previous = await h.inspect(a);
  expect(previous.body.observation.entry.id).toBe(second.body.entry.id);
  expect(previous.body.observation.entry.id).not.toBe(paid.body.observation.entry.id);
  expect(previous.body.observation.hold.state).toBe("released");
  expect((await h.submit(a)).body).toEqual(previous.body);
  expect((await h.inspect(reserve)).body.observation.hold.state).toBe("released");
  expect((await h.submit(reserve)).body.observation.hold).toEqual(previous.body.observation.hold);
  expect(h.invariants(ORG_A)).toMatchObject({ balance: 6000, held: 0, lines: 5 });
});

it("tracks original budget windows, final captures and a swept reservation", async () => {
  const h = await service();
  await h.fund(ORG_A, 20);
  const govern = await token({ app: "govern", scope: "wallet:govern wallet:read" });
  const budget = { subject: { kind: "agent", agentId: AGENT }, window: "day", limitCredits: 5 };
  expect((await h.call("PUT", "/v1/budgets", govern, budget)).status).toBeLessThan(300);
  const reservation = { kind: "hold", idempotencyKey: "ceiling", credits: 5, ttlSeconds: 30 };
  h.state.clock = Date.UTC(2026, 11, 8) - 5000;
  const first = await h.submit(reservation);
  expect((await h.submit(usage)).body).toMatchObject({ error: "budget_exceeded" });
  const holdId = first.body.observation.hold.id;
  const capture = { kind: "capture", holdId, micros: 2000, final: true, idempotencyKey: "end" };
  expect((await h.submit({ ...capture, micros: 5001 })).body).toMatchObject({ error: "over_hold" });
  h.state.clock += 6000;
  expect((await h.submit(capture)).body.observation.hold.state).toBe("captured");
  expect((await h.inspect(capture)).body.observation).toMatchObject({
    entry: { micros: 2000 },
    hold: { capturedMicros: 2000 },
  });
  const again = { ...reservation, idempotencyKey: "second.day" };
  const next = (await h.submit(again)).body.observation.hold;
  h.state.clock += 31000;
  expect((await h.submit({ ...capture, holdId: next.id, idempotencyKey: "late" })).body).toMatchObject({
    error: "hold_expired",
  });
  expect((await h.inspect(again)).body.observation.hold.state).toBe("open");
  expect(h.invariants(ORG_A).held).toBe(5000);
  await sweepExpired(h.d1, h.state.clock);
  expect((await h.inspect(again)).body.observation.hold.state).toBe("expired");
  expect(h.invariants(ORG_A)).toMatchObject({ balance: 18000, held: 0, lines: 6 });
});

it("keeps the new resource on the billing app's scoped backend principal", async () => {
  const h = await service();
  await h.fund(ORG_A, 10);
  for (const mode of ["submit", "inspect"]) {
    const path = "/v1/meter/" + mode;
    for (const other of [{ orgId: ORG_B }, { appId: "another" }]) {
      expect((await h.call("POST", path, h.machine, { ...plan(usage), ...other })).status).toBe(403);
    }
    for (const visitor of [
      { role: "owner" as const },
      { scope: "wallet:read" },
      { app: null },
      { app: "another" },
      { orgId: ORG_B },
    ]) {
      expect((await h.call("POST", path, await token(visitor), plan(usage))).status).toBe(403);
    }
    for (const invalid of [
      { ...plan(usage), meterVersion: 2 },
      { ...plan(usage), extra: true },
      plan({ ...usage, credits: 1 }),
      plan({ ...usage, agentId: AGENT }),
      plan({ ...usage, micros: 0 }),
      plan({ ...usage, quantity: 7 }),
      plan({ ...usage, micros: -1 }),
      plan({ ...usage, kind: "hold" }),
      plan({ kind: "release", holdId: "other" }),
      " ".repeat(16500),
    ]) {
      expect((await h.call("POST", path, h.machine, invalid)).status).toBe(400);
    }
  }
  expect(h.invariants(ORG_A)).toMatchObject({ balance: 10000, lines: 1 });
});

it("meters probes separately without minting a challenge or changing a wallet", async () => {
  const defaults = DEFAULT_BILLING_LIMITS.defaults;
  const h = harness({
    x402: null,
    facilitator: null,
    card: null,
    limits: { ...DEFAULT_BILLING_LIMITS, defaults: { ...defaults, read: { principal: 1, org: 2 } } },
  });
  const machine = await auth();
  const call = (suffix: string) => h.call("POST", "/v1/meter/" + suffix, machine, plan(usage));
  expect((await call("inspect")).status).toBe(200);
  const busy = await call("inspect");
  expect(busy.status).toBe(429);
  expect(busy.headers.get("retry-after")).toBeTruthy();
  const refused = await call("submit");
  expect(refused.status).toBe(402);
  expect(refused.body).toEqual({
    meterVersion: 1,
    binding: await meterBinding(MeterRequest.parse(plan(usage))),
    error: "insufficient_funds",
  });
  expect(h.invariants(ORG_A)).toMatchObject({ balance: 0, lines: 0, held: 0 });
});
