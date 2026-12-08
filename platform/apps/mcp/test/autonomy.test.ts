import { describe, expect, it } from "vitest";
import type { PolicyAction, ToolPolicyDeclaration } from "@admetos/contracts";
import {
  DEFAULT_SHADOW_BUDGET,
  METER_FLUSH_CALLS,
  METER_FLUSH_MS,
  METER_RETENTION_DAYS,
  autonomyMeters,
  autonomyReport,
  callFacts,
  d1MeterStore,
  summarize,
  utcDay,
  type CallFacts,
  type MeteredCall,
} from "../src/autonomy.js";
import { toolAction } from "../src/policy.js";
import { sqliteD1 } from "./d1.js";

const ORG = "org_acme0001";
const T0 = Date.parse("2026-12-08T09:00:00.000Z");

async function facts(declared: Record<string, unknown> | undefined, args: Record<string, unknown> = {}, served: (tool: string) => boolean = () => true): Promise<CallFacts> {
  const d = declared as ToolPolicyDeclaration | undefined;
  const action: PolicyAction = await toolAction("operate", "tool", d, args);
  return callFacts(action, d, args, served);
}

describe("what one call reaches, from its declaration", () => {
  it("counts one record for a change that declares no cardinality, and none for a read", async () => {
    expect(await facts({ name: "tool", effect: "write" })).toEqual({ effect: "write", targeted: false, compensable: false, records: 1, recipients: 0 });
    expect(await facts({ name: "tool", effect: "read" })).toEqual({ effect: "read", targeted: false, compensable: false, records: 0, recipients: 0 });
    // Undeclared is destructive (ADR 0025): one record, counted as a delete by the meters.
    expect(await facts(undefined)).toMatchObject({ effect: "destructive", records: 1 });
  });

  it("reads a declared cardinality: fixed, an array's length or an integer, capped at its max, never below one", async () => {
    const records = (r: unknown, args: Record<string, unknown>) => facts({ name: "tool", effect: "write", cardinality: { records: r } }, args).then((f) => f.records);
    expect(await records(25, {})).toBe(25);
    expect(await records({ argument: "ids" }, { ids: ["a", "b", "c"] })).toBe(3);
    expect(await records({ argument: "count" }, { count: 40 })).toBe(40);
    expect(await records({ argument: "ids", max: 2 }, { ids: ["a", "b", "c"] })).toBe(2);
    expect(await records({ argument: "ids" }, { ids: [] })).toBe(1);
    expect(await records({ argument: "ids" }, { ids: "not a list" })).toBe(1);
    expect(await records("garbage", {})).toBe(1);
    expect(await records(10_000_000, {})).toBe(100_000);
  });

  it("counts recipients only for an external call", async () => {
    const send = { name: "tool", effect: "external", cardinality: { recipients: { argument: "to" } } };
    expect(await facts(send, { to: ["a@x.test", "b@x.test"] })).toMatchObject({ records: 1, recipients: 2 });
    expect(await facts({ name: "tool", effect: "external" })).toMatchObject({ recipients: 1 });
  });

  it("is compensable only with an inverse tool declared, never manual or none, never a read", async () => {
    const inverse = { tool: "reopen_task", arguments: { id: "/arguments/id" } };
    expect((await facts({ name: "tool", effect: "write", compensation: inverse })).compensable).toBe(true);
    expect((await facts({ name: "tool", effect: "write", compensation: "manual" })).compensable).toBe(false);
    expect((await facts({ name: "tool", effect: "write", compensation: "none" })).compensable).toBe(false);
    expect((await facts({ name: "tool", effect: "read", compensation: inverse })).compensable).toBe(false);
  });

  it("is compensable only when the caller is served the inverse tool: otherwise it is manual", async () => {
    // Operate serves create_task to people too, but delete_task to agents only.
    const create = { name: "create_task", effect: "write", compensation: { tool: "delete_task", arguments: { taskId: "/result" } } };
    const agent = new Set(["create_task", "delete_task"]);
    const person = new Set(["create_task"]);
    expect((await facts(create, {}, (t) => agent.has(t))).compensable).toBe(true);
    expect((await facts(create, {}, (t) => person.has(t))).compensable).toBe(false);
  });

  it("names its record only when the tool declares a target and the argument is a URN of this app", async () => {
    const d = { name: "tool", effect: "write", target: { argument: "id" } };
    expect((await facts(d, { id: "urn:admetos:operate:task:t1" })).targeted).toBe(true);
    expect((await facts(d, { id: "urn:admetos:podium:call:c1" })).targeted).toBe(false);
    expect((await facts(d, {})).targeted).toBe(false);
  });
});

const write = (agent: string, records = 1, extra: Partial<CallFacts> = {}): MeteredCall => ({
  org: ORG,
  agent,
  app: "operate",
  tool: "update_tasks",
  facts: { effect: "write", targeted: true, compensable: false, records, recipients: 0, ...extra },
});

function meters(d1 = sqliteD1(), opts: { now?: () => number } = {}) {
  const logs: Record<string, unknown>[] = [];
  let clock = T0;
  const m = autonomyMeters({ store: d1MeterStore(d1.db), now: opts.now ?? (() => clock), log: (e) => logs.push(e) });
  return { m, d1, logs, advance: (ms: number) => (clock += ms) };
}

describe("counting off the hot path", () => {
  it("writes nothing while calls are counted, then one batch for the lot", async () => {
    const { m, d1, advance } = meters();
    for (let i = 0; i < 300; i++) m.decided(write(i % 2 ? "agt_a" : "agt_b"), "allow");
    expect(d1.state.batches).toBe(0);
    expect(m.due()).toBe(false);
    advance(METER_FLUSH_MS);
    expect(m.due()).toBe(true);
    await m.flush();
    // One round trip: one org row and one row per agent, then the hourly prune.
    expect(d1.state.batches).toBe(2);
    expect(d1.rows("autonomy_daily")).toMatchObject([{ org_id: ORG, day: "2026-12-08", calls: 300, changes: 300, targeted: 300, allowed: 300 }]);
    expect(d1.rows("autonomy_agent_daily").map((r) => [r.agent_id, r.calls, r.records])).toEqual([
      ["agt_a", 150, 150],
      ["agt_b", 150, 150],
    ]);
    expect(m.pending()).toEqual({ orgs: 0, agents: 0 });
    expect(m.due()).toBe(false);
  });

  it("is due early once many calls wait, but never twice a second", async () => {
    const { m, advance } = meters();
    for (let i = 0; i < METER_FLUSH_CALLS; i++) m.decided(write("agt_a"), "allow");
    expect(m.due()).toBe(false);
    advance(1000);
    expect(m.due()).toBe(true);
  });

  it("keeps the counts when D1 is down and writes them on the next flush, never throwing", async () => {
    const { m, d1, logs, advance } = meters();
    m.decided(write("agt_a", 3), "allow");
    d1.state.down = true;
    advance(METER_FLUSH_MS);
    await expect(m.flush()).resolves.toBeUndefined();
    expect(logs).toContainEqual(expect.objectContaining({ event: "mcp.meters_unavailable", op: "add" }));
    m.decided(write("agt_a", 2), "allow");
    d1.state.down = false;
    advance(METER_FLUSH_MS);
    await m.flush();
    expect(d1.rows("autonomy_agent_daily")).toMatchObject([{ agent_id: "agt_a", calls: 2, records: 5 }]);
  });

  it("adds across isolates: two meters on one database sum, and each learns the other's totals on flush", async () => {
    const d1 = sqliteD1();
    const a = meters(d1);
    const b = meters(d1);
    a.m.decided(write("agt_a", 300), "allow");
    b.m.decided(write("agt_a", 150), "allow");
    a.advance(METER_FLUSH_MS);
    b.advance(METER_FLUSH_MS);
    await a.m.flush();
    await b.m.flush();
    expect(d1.rows("autonomy_agent_daily")).toMatchObject([{ agent_id: "agt_a", records: 450 }]);
    // a has written its own 300 but now learns the fleet's 450 on its next flush; 100 more passes the 500 budget.
    a.m.decided(write("agt_a", 1), "allow");
    await a.m.flush();
    a.m.decided(write("agt_a", 100), "allow");
    expect(a.logs.filter((l) => l.event === "mcp.budget_shadow")).toEqual([
      expect.objectContaining({ agent: "agt_a", budgets: ["records"], used: { records: 451 }, call: { records: 100 }, limit: { records: 500 }, enforced: false }),
    ]);
  });

  it("deletes rows past retention a few at a time", async () => {
    const d1 = sqliteD1();
    const old = utcDay(T0 - (METER_RETENTION_DAYS + 1) * 86_400_000);
    d1.sqlite.exec(`INSERT INTO autonomy_daily (org_id, day, calls) VALUES ('${ORG}', '${old}', 1), ('${ORG}', '2026-12-01', 1)`);
    d1.sqlite.exec(`INSERT INTO autonomy_agent_daily (org_id, day, agent_id, calls) VALUES ('${ORG}', '${old}', 'agt_a', 1)`);
    const { m, advance } = meters(d1);
    m.decided(write("agt_a"), "allow");
    advance(METER_FLUSH_MS);
    await m.flush();
    expect(d1.rows("autonomy_daily").map((r) => r.day)).toEqual(["2026-12-01", "2026-12-08"]);
    expect(d1.rows("autonomy_agent_daily").map((r) => r.day)).toEqual(["2026-12-08"]);
  });
});

describe("shadow budgets (frontier F5)", () => {
  it("logs a call past a default budget, counts it, and lets it through", async () => {
    const { m, d1, logs, advance } = meters();
    m.decided(write("agt_a", 300), "allow");
    m.decided(write("agt_a", 200), "allow");
    expect(logs.filter((l) => l.event === "mcp.budget_shadow")).toHaveLength(0);
    m.decided(write("agt_a", 1), "allow");
    m.decided({ ...write("agt_a"), facts: { effect: "destructive", targeted: false, compensable: false, records: 1, recipients: 0 } }, "allow");
    const shadow = logs.filter((l) => l.event === "mcp.budget_shadow");
    expect(shadow).toEqual([
      expect.objectContaining({ org: ORG, agent: "agt_a", app: "operate", tool: "update_tasks", budgets: ["records"], used: { records: 500 }, limit: { records: DEFAULT_SHADOW_BUDGET.records }, enforced: false }),
      expect.objectContaining({ budgets: ["records"], used: { records: 501 } }),
    ]);
    advance(METER_FLUSH_MS);
    await m.flush();
    expect(d1.rows("autonomy_daily")).toMatchObject([{ shadow_holds: 2, allowed: 4 }]);
    expect(d1.rows("autonomy_agent_daily")).toMatchObject([{ records: 502, deletes: 1, shadow_holds: 2 }]);
  });

  it("counts reach only for changes that go through: not reads, denials or held calls until they run", async () => {
    const { m, d1, advance } = meters();
    m.decided({ ...write("agt_a"), facts: { effect: "read", targeted: false, compensable: false, records: 0, recipients: 0 } }, "allow");
    m.decided(write("agt_a", 900), "deny");
    m.decided(write("agt_a", 900), "require_approval", 2);
    m.decided(write("agt_a", 900), "unavailable");
    advance(METER_FLUSH_MS);
    await m.flush();
    expect(d1.rows("autonomy_daily")).toMatchObject([{ calls: 4, changes: 3, allowed: 1, denied: 1, held: 1, unavailable: 1, asked: 2, shadow_holds: 0 }]);
    expect(d1.rows("autonomy_agent_daily")).toMatchObject([{ calls: 4, records: 0 }]);
    m.ran(write("agt_a", 900));
    advance(METER_FLUSH_MS);
    await m.flush();
    expect(d1.rows("autonomy_agent_daily")).toMatchObject([{ calls: 4, records: 900, shadow_holds: 1 }]);
  });

  it("starts again each UTC day", async () => {
    let clock = Date.parse("2026-12-08T23:59:00.000Z");
    const { m, logs } = meters(sqliteD1(), { now: () => clock });
    m.decided(write("agt_a", 500), "allow");
    await m.flush();
    clock += 2 * 60_000;
    m.decided(write("agt_a", 500), "allow");
    expect(logs.filter((l) => l.event === "mcp.budget_shadow")).toHaveLength(0);
  });
});

describe("the report", () => {
  /** The fixture: two days of one org. */
  const rows = {
    days: [
      { day: "2026-12-07", calls: 600, changes: 400, targeted: 150, compensable: 40, allowed: 560, denied: 10, held: 28, unavailable: 2, asked: 50, answered: 20, lapsed: 3, answer_seconds: 24_000, answer_1m: 4, answer_10m: 6, answer_1h: 5, answer_1d: 4, answer_late: 1, shadow_holds: 2 },
      { day: "2026-12-08", calls: 400, changes: 100, targeted: 50, compensable: 10, allowed: 390, denied: 5, held: 5, unavailable: 0, asked: 10, answered: 5, lapsed: 0, answer_seconds: 1_000, answer_1m: 3, answer_10m: 2, answer_1h: 0, answer_1d: 0, answer_late: 0, shadow_holds: 0 },
    ],
    agents: [
      { day: "2026-12-07", agent: "agt_b", calls: 200, records: 120, sends: 0, deletes: 0, shadow_holds: 0 },
      { day: "2026-12-07", agent: "agt_a", calls: 400, records: 620, sends: 3, deletes: 1, shadow_holds: 2 },
      { day: "2026-12-08", agent: "agt_a", calls: 300, records: 80, sends: 0, deletes: 0, shadow_holds: 0 },
      { day: "2026-12-08", agent: "agt_b", calls: 100, records: 120, sends: 0, deletes: 0, shadow_holds: 0 },
    ],
  };

  it("derives the numbers the console shows", () => {
    const r = summarize(ORG, "2026-12-07", "2026-12-08", 2, rows, DEFAULT_SHADOW_BUDGET);
    expect(r).toEqual({
      orgId: ORG,
      from: "2026-12-07",
      to: "2026-12-08",
      days: 2,
      calls: 1000,
      changes: 500,
      decisions: { allowed: 950, denied: 15, held: 33, unavailable: 2 },
      askedPer1000: 60,
      asked: 60,
      targetedShare: 0.2,
      compensableShare: 0.1,
      approvals: {
        answered: 25,
        lapsed: 3,
        // 7 under a minute, 15 within ten: the 13th answer is in "1 to 10 minutes".
        median: "1 to 10 minutes",
        meanSeconds: 1000,
        buckets: [
          { label: "under a minute", count: 7 },
          { label: "1 to 10 minutes", count: 8 },
          { label: "10 minutes to an hour", count: 5 },
          { label: "1 to 24 hours", count: 4 },
          { label: "over a day", count: 1 },
        ],
      },
      shadowHolds: 2,
      budget: { records: 500, sends: 200, deletes: 50 },
      agents: [
        { agentId: "agt_a", calls: 700, records: 700, sends: 3, deletes: 1, busiestDay: { day: "2026-12-07", records: 620 }, daysOverBudget: 1, shadowHolds: 2 },
        { agentId: "agt_b", calls: 300, records: 240, sends: 0, deletes: 0, busiestDay: { day: "2026-12-07", records: 120 }, daysOverBudget: 0, shadowHolds: 0 },
      ],
    });
  });

  it("says null rather than zero where there is nothing to divide", () => {
    const r = summarize(ORG, "2026-12-08", "2026-12-08", 1, { days: [], agents: [] }, DEFAULT_SHADOW_BUDGET);
    expect(r).toMatchObject({ calls: 0, askedPer1000: null, targetedShare: null, compensableShare: null, approvals: { answered: 0, median: null, meanSeconds: null }, agents: [] });
  });

  it("reads one org's last N days from D1, today included, and nothing of another org", async () => {
    const d1 = sqliteD1();
    d1.sqlite.exec(`INSERT INTO autonomy_daily (org_id, day, calls, asked) VALUES
      ('${ORG}', '2026-12-08', 10, 1), ('${ORG}', '2026-12-02', 5, 0), ('${ORG}', '2026-12-01', 99, 9), ('org_other001', '2026-12-08', 1000, 1000)`);
    d1.sqlite.exec(`INSERT INTO autonomy_agent_daily (org_id, day, agent_id, calls, records) VALUES ('${ORG}', '2026-12-08', 'agt_a', 10, 4), ('org_other001', '2026-12-08', 'agt_z', 1000, 1000)`);
    const r = await autonomyReport(d1MeterStore(d1.db), ORG, 7, { now: T0 });
    expect(r).toMatchObject({ from: "2026-12-02", to: "2026-12-08", days: 7, calls: 15, asked: 1, agents: [{ agentId: "agt_a", records: 4 }] });
    // Out of range asks are clamped: at least one day, at most ninety.
    expect((await autonomyReport(d1MeterStore(d1.db), ORG, 0, { now: T0 })).days).toBe(1);
    expect((await autonomyReport(d1MeterStore(d1.db), ORG, 1000, { now: T0 })).days).toBe(90);
  });
});
