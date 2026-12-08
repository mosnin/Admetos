import { compensationFor, type PolicyAction, type PolicyDecision, type ToolPolicyDeclaration } from "@admetos/contracts";

/**
 * The gateway's autonomy meters (specs/mcp-gateway.md, "Autonomy meters";
 * frontier F5's baseline). They count what agents ask of the gateway and what
 * that asks of people, per org per UTC day, so a workspace can see how much
 * attention its agents cost and how far they reach. They only observe: no
 * count is read on the path of a call, and nothing here holds or refuses one.
 *
 * Counting happens in memory, per isolate. A flush writes the deltas in one
 * D1 batch, one upsert per org and day and one per agent and day touched, at
 * most every `METER_FLUSH_MS` (or sooner once `METER_FLUSH_CALLS` calls are
 * waiting), after the response. An isolate that is evicted before it flushes
 * loses at most that window: the numbers are a floor, not an invoice.
 */

/** Longest a delta waits in memory before a flush is due. */
export const METER_FLUSH_MS = 10_000;
/** Calls waiting that make a flush due sooner, at most once a second. */
export const METER_FLUSH_CALLS = 500;
/** Upserts in one flush; the rest wait for the next. */
export const METER_MAX_ROWS_PER_FLUSH = 100;
/** Distinct org, day and agent keys held in memory at once; deltas past it are dropped and logged. */
export const METER_MAX_PENDING_KEYS = 10_000;
/** Days a meter row is kept; older rows are deleted a few at a time during flushes. */
export const METER_RETENTION_DAYS = 400;
const PRUNE_EVERY_MS = 60 * 60_000;
const PRUNE_ROWS = 200;

/**
 * The default per-agent, per-day budgets frontier F5 proposes, in shadow: a
 * call past one is logged as `mcp.budget_shadow` and counted, and runs as it
 * would have anyway. Starting values to be measured against, not limits.
 */
export const DEFAULT_SHADOW_BUDGET = { records: 500, sends: 200, deletes: 50 } as const;
export type ShadowBudget = { records: number; sends: number; deletes: number };

/** Most days one report covers. */
export const REPORT_MAX_DAYS = 90;
/** Most agents one report lists, busiest first. */
export const REPORT_MAX_AGENTS = 50;

/** The approval answer-time buckets, in seconds, each an upper bound; the last is everything slower. */
export const ANSWER_BUCKETS = [
  { key: "answer_1m", upTo: 60, label: "under a minute" },
  { key: "answer_10m", upTo: 600, label: "1 to 10 minutes" },
  { key: "answer_1h", upTo: 3600, label: "10 minutes to an hour" },
  { key: "answer_1d", upTo: 86_400, label: "1 to 24 hours" },
  { key: "answer_late", upTo: Infinity, label: "over a day" },
] as const;
type AnswerKey = (typeof ANSWER_BUCKETS)[number]["key"];

const ORG_COLUMNS = [
  "calls",
  "changes",
  "targeted",
  "compensable",
  "allowed",
  "denied",
  "held",
  "unavailable",
  "asked",
  "answered",
  "lapsed",
  "answer_seconds",
  ...ANSWER_BUCKETS.map((b) => b.key),
  "shadow_holds",
] as const;
const AGENT_COLUMNS = ["calls", "records", "sends", "deletes", "shadow_holds"] as const;
type OrgColumn = (typeof ORG_COLUMNS)[number];
type AgentColumn = (typeof AGENT_COLUMNS)[number];
export type OrgCounts = Record<OrgColumn, number>;
export type AgentCounts = Record<AgentColumn, number>;

/** What one call reaches, from the installed manifest's declaration and the call's arguments. */
export interface CallFacts {
  effect: PolicyAction["effect"];
  /** The call named its record: the tool declares a target and the argument held a URN of this app. */
  targeted: boolean;
  /**
   * The tool declares an inverse tool that takes the call back (ADR 0032),
   * and the app serves it to the principal that made the call: the inverse
   * runs as that principal only, so one it is not served is `manual`
   * (`compensationFor`). `manual` and `none` are not compensable either.
   */
  compensable: boolean;
  /** Records the call changes: its declared cardinality, else one; none for a read. */
  records: number;
  /** Recipients an external call reaches: its declared cardinality, else one; none otherwise. */
  recipients: number;
}

/**
 * The facts a meter needs, read tolerantly: `cardinality` and `compensation`
 * are optional manifest fields (frontier F1, F6), and a declaration that
 * leaves them out, or carries a shape this build does not know, counts one
 * record (or one recipient) per call and is not compensable.
 */
export function callFacts(action: PolicyAction, declared: ToolPolicyDeclaration | undefined, args: Record<string, unknown>, served: (tool: string) => boolean): CallFacts {
  const extra = (declared ?? {}) as { cardinality?: unknown; compensation?: unknown };
  const cardinality = extra.cardinality && typeof extra.cardinality === "object" ? (extra.cardinality as { records?: unknown; recipients?: unknown }) : {};
  const changes = action.effect !== "read";
  const compensation = extra.compensation;
  return {
    effect: action.effect,
    targeted: action.target !== undefined,
    compensable:
      changes &&
      typeof compensation === "object" &&
      compensation !== null &&
      typeof (compensation as { tool?: unknown }).tool === "string" &&
      compensationFor({ effect: action.effect, compensation: compensation as ToolPolicyDeclaration["compensation"] }, served) === "inverse",
    records: changes ? countOf(cardinality.records, args) : 0,
    recipients: action.effect === "external" ? countOf(cardinality.recipients, args) : 0,
  };
}

const MAX_DECLARED = 100_000;

/** A declared count: a fixed number, or read from an argument (an array's length or an integer), capped. Anything else is one. */
function countOf(source: unknown, args: Record<string, unknown>): number {
  if (typeof source === "number" && Number.isSafeInteger(source) && source >= 1) return Math.min(source, MAX_DECLARED);
  if (source && typeof source === "object" && typeof (source as { argument?: unknown }).argument === "string") {
    const s = source as { argument: string; max?: unknown };
    const max = typeof s.max === "number" && Number.isSafeInteger(s.max) && s.max >= 1 ? Math.min(s.max, MAX_DECLARED) : MAX_DECLARED;
    const value = args[s.argument];
    const n = Array.isArray(value) ? value.length : typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
    // An empty list or zero still made a call; a bad value counts as one, never as nothing.
    if (n !== undefined) return Math.min(Math.max(n, 1), max);
  }
  return 1;
}

/** Where the meters' rows live. The Worker's is D1 (`d1MeterStore`). */
export interface MeterStore {
  /**
   * Add these deltas in one batch. Returns, for each agent row written, its
   * totals after the add (every isolate's counts, not only this one's), so the
   * shadow budgets see the rest of the fleet within one flush.
   */
  add(orgRows: { org: string; day: string; counts: Partial<OrgCounts> }[], agentRows: { org: string; day: string; agent: string; counts: Partial<AgentCounts> }[]): Promise<{ org: string; day: string; agent: string; totals: AgentCounts }[]>;
  /** Delete up to `limit` rows older than `beforeDay`. */
  prune(beforeDay: string, limit: number): Promise<void>;
  /** One org's rows for the days from `fromDay` to `toDay`, inclusive. */
  read(org: string, fromDay: string, toDay: string): Promise<{ days: ({ day: string } & OrgCounts)[]; agents: ({ day: string; agent: string } & AgentCounts)[] }>;
}

/** The meters in D1 (migrations/0001_autonomy.sql). */
export function d1MeterStore(db: D1Database): MeterStore {
  const upsert = (table: string, keys: readonly string[], cols: readonly string[], counts: Record<string, number | undefined>, returning: boolean) => {
    const set = cols.filter((c) => counts[c]);
    const names = [...keys, ...set];
    const assign = set.length ? set.map((c) => `${c} = ${c} + excluded.${c}`).join(", ") : `${keys[0]} = excluded.${keys[0]}`;
    return {
      sql: `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (${keys.join(", ")}) DO UPDATE SET ${assign}${returning ? ` RETURNING ${cols.join(", ")}` : ""}`,
      values: set.map((c) => counts[c]!),
    };
  };
  return {
    async add(orgRows, agentRows) {
      const statements: D1PreparedStatement[] = [];
      for (const r of orgRows) {
        const q = upsert("autonomy_daily", ["org_id", "day"], ORG_COLUMNS, r.counts, false);
        statements.push(db.prepare(q.sql).bind(r.org, r.day, ...q.values));
      }
      for (const r of agentRows) {
        const q = upsert("autonomy_agent_daily", ["org_id", "day", "agent_id"], AGENT_COLUMNS, r.counts, true);
        statements.push(db.prepare(q.sql).bind(r.org, r.day, r.agent, ...q.values));
      }
      if (!statements.length) return [];
      const results = await db.batch<AgentCounts>(statements);
      return agentRows.map((r, i) => {
        const row = results[orgRows.length + i]?.results?.[0];
        return { org: r.org, day: r.day, agent: r.agent, totals: Object.fromEntries(AGENT_COLUMNS.map((c) => [c, Number(row?.[c] ?? 0)])) as AgentCounts };
      });
    },
    async prune(beforeDay, limit) {
      await db.batch(
        ["autonomy_daily", "autonomy_agent_daily"].map((t) => db.prepare(`DELETE FROM ${t} WHERE rowid IN (SELECT rowid FROM ${t} WHERE day < ? LIMIT ?)`).bind(beforeDay, limit)),
      );
    },
    async read(org, fromDay, toDay) {
      const [days, agents] = await db.batch([
        db.prepare(`SELECT day, ${ORG_COLUMNS.join(", ")} FROM autonomy_daily WHERE org_id = ? AND day >= ? AND day <= ? ORDER BY day`).bind(org, fromDay, toDay),
        db.prepare(`SELECT day, agent_id AS agent, ${AGENT_COLUMNS.join(", ")} FROM autonomy_agent_daily WHERE org_id = ? AND day >= ? AND day <= ? ORDER BY day`).bind(org, fromDay, toDay),
      ]);
      return {
        days: (days?.results ?? []) as ({ day: string } & OrgCounts)[],
        agents: (agents?.results ?? []) as ({ day: string; agent: string } & AgentCounts)[],
      };
    },
  };
}

/** The UTC day of a time, as `YYYY-MM-DD`. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const zeroAgent = (): AgentCounts => ({ calls: 0, records: 0, sends: 0, deletes: 0, shadow_holds: 0 });

/** One agent's call, as the gateway saw it, to meter. */
export interface MeteredCall {
  org: string;
  agent: string;
  app: string;
  tool: string;
  facts: CallFacts;
}

export function autonomyMeters(opts: {
  store: MeterStore;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
  budget?: ShadowBudget;
  flushMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((entry) => console.log(JSON.stringify(entry)));
  const budget = opts.budget ?? DEFAULT_SHADOW_BUDGET;
  const flushMs = opts.flushMs ?? METER_FLUSH_MS;
  // Deltas not yet written, by "org day" and "org day agent".
  let orgPending = new Map<string, Partial<OrgCounts>>();
  let agentPending = new Map<string, Partial<AgentCounts>>();
  // Each agent's totals for the day as of this isolate's last flush.
  const agentTotals = new Map<string, AgentCounts>();
  let pendingCalls = 0;
  let lastFlush = now();
  let lastPrune = -Infinity;
  let flushing: Promise<void> | undefined;
  let dropped = 0;

  function bump<K extends string>(map: Map<string, Partial<Record<K, number>>>, key: string, counts: Partial<Record<K, number>>): void {
    let row = map.get(key);
    if (!row) {
      if (orgPending.size + agentPending.size >= METER_MAX_PENDING_KEYS) {
        dropped++;
        return;
      }
      row = {};
      map.set(key, row);
    }
    for (const [k, v] of Object.entries(counts) as [K, number][]) if (v) row[k] = (row[k] ?? 0) + v;
  }

  const orgKey = (org: string, day = utcDay(now())) => `${org} ${day}`;
  const agentKey = (org: string, agent: string, day = utcDay(now())) => `${org} ${day} ${agent}`;

  /** The call's reach, added to its agent's day, and logged when a default budget would have held it. */
  function touched(c: MeteredCall): void {
    const reach = { records: c.facts.records, sends: c.facts.recipients, deletes: c.facts.effect === "destructive" ? 1 : 0 };
    const key = agentKey(c.org, c.agent);
    const known = agentTotals.get(key) ?? zeroAgent();
    const mine = agentPending.get(key) ?? {};
    const over = (["records", "sends", "deletes"] as const).filter((k) => reach[k] > 0 && known[k] + (mine[k] ?? 0) + reach[k] > budget[k]);
    if (over.length) {
      log({
        event: "mcp.budget_shadow",
        org: c.org,
        agent: c.agent,
        app: c.app,
        tool: c.tool,
        budgets: over,
        used: Object.fromEntries(over.map((k) => [k, known[k] + (mine[k] ?? 0)])),
        call: Object.fromEntries(over.map((k) => [k, reach[k]])),
        limit: Object.fromEntries(over.map((k) => [k, budget[k]])),
        enforced: false,
      });
      bump(orgPending, orgKey(c.org), { shadow_holds: 1 });
    }
    bump(agentPending, key, { ...reach, ...(over.length ? { shadow_holds: 1 } : {}) });
  }

  return {
    budget,
    /** An agent's call and the decision it got (or `unavailable` when none could be had). */
    decided(c: MeteredCall, decision: PolicyDecision["decision"] | "unavailable", asked = 0): void {
      pendingCalls++;
      const changes = c.facts.effect !== "read";
      bump(orgPending, orgKey(c.org), {
        calls: 1,
        changes: changes ? 1 : 0,
        targeted: c.facts.targeted ? 1 : 0,
        compensable: c.facts.compensable ? 1 : 0,
        [decision === "allow" ? "allowed" : decision === "deny" ? "denied" : decision === "require_approval" ? "held" : "unavailable"]: 1,
        asked,
      });
      bump(agentPending, agentKey(c.org, c.agent), { calls: 1 });
      if (decision === "allow" && changes) touched(c);
    },
    /** A held call that was approved and is now running: it reaches what it reaches. */
    ran(c: MeteredCall): void {
      if (c.facts.effect !== "read") touched(c);
    },
    /** A held call's approval was answered (approved or denied), `seconds` after it was held. */
    answered(org: string, seconds: number): void {
      const s = Math.max(0, Math.round(seconds));
      const bucket = ANSWER_BUCKETS.find((b) => s < b.upTo)!.key;
      bump(orgPending, orgKey(org), { answered: 1, answer_seconds: s, [bucket]: 1 } as Partial<OrgCounts>);
    },
    /** A held call's approval lapsed with nobody answering. */
    lapsed(org: string): void {
      bump(orgPending, orgKey(org), { lapsed: 1 });
    },
    /** Whether a flush should run after this response. */
    due(): boolean {
      if (flushing || (!orgPending.size && !agentPending.size)) return false;
      const since = now() - lastFlush;
      return since >= flushMs || (pendingCalls >= METER_FLUSH_CALLS && since >= 1000);
    },
    /** Write what is pending, at most `METER_MAX_ROWS_PER_FLUSH` rows, in one batch. Never throws. */
    flush(): Promise<void> {
      flushing ??= (async () => {
        lastFlush = now();
        const orgs = [...orgPending].slice(0, METER_MAX_ROWS_PER_FLUSH);
        const agents = [...agentPending].slice(0, Math.max(0, METER_MAX_ROWS_PER_FLUSH - orgs.length));
        for (const [k] of orgs) orgPending.delete(k);
        for (const [k] of agents) agentPending.delete(k);
        pendingCalls = 0;
        const today = utcDay(now());
        try {
          const totals = await opts.store.add(
            orgs.map(([k, counts]) => {
              const [org, day] = k.split(" ") as [string, string];
              return { org, day, counts };
            }),
            agents.map(([k, counts]) => {
              const [org, day, agent] = k.split(" ") as [string, string, string];
              return { org, day, agent, counts };
            }),
          );
          for (const t of totals) if (t.day === today) agentTotals.set(`${t.org} ${t.day} ${t.agent}`, t.totals);
          // Yesterday's totals are no use to a budget that starts again at midnight.
          for (const k of agentTotals.keys()) if (k.split(" ")[1] !== today) agentTotals.delete(k);
          if (dropped) {
            log({ event: "mcp.meters_dropped", deltas: dropped, reason: "too many keys pending" });
            dropped = 0;
          }
        } catch (err) {
          // Put them back to try again; what does not fit is dropped and said.
          for (const [k, counts] of orgs) bump(orgPending, k, counts);
          for (const [k, counts] of agents) bump(agentPending, k, counts);
          log({ event: "mcp.meters_unavailable", op: "add", rows: orgs.length + agents.length, reason: err instanceof Error ? err.message : String(err) });
        }
        if (now() - lastPrune >= PRUNE_EVERY_MS) {
          lastPrune = now();
          await opts.store.prune(utcDay(now() - METER_RETENTION_DAYS * 86_400_000), PRUNE_ROWS).catch((err) =>
            log({ event: "mcp.meters_unavailable", op: "prune", reason: err instanceof Error ? err.message : String(err) }),
          );
        }
      })().finally(() => {
        flushing = undefined;
      });
      return flushing;
    },
    /** What is waiting in memory, for tests. */
    pending(): { orgs: number; agents: number } {
      return { orgs: orgPending.size, agents: agentPending.size };
    },
    /** Drop everything waiting (for tests that reset). */
    reset(): void {
      orgPending = new Map();
      agentPending = new Map();
      agentTotals.clear();
      pendingCalls = 0;
    },
  };
}

export type AutonomyMeters = ReturnType<typeof autonomyMeters>;

// ---- the report ------------------------------------------------------------

export interface AutonomyAgentRow {
  agentId: string;
  calls: number;
  records: number;
  sends: number;
  deletes: number;
  /** The agent's day with the most records touched, and how many. */
  busiestDay: { day: string; records: number } | null;
  /** Days on which any default budget was passed. */
  daysOverBudget: number;
  shadowHolds: number;
}

export interface AutonomyReport {
  orgId: string;
  /** First and last UTC day covered, inclusive. */
  from: string;
  to: string;
  days: number;
  calls: number;
  changes: number;
  decisions: { allowed: number; denied: number; held: number; unavailable: number };
  /** Decisions asked of people (the approvals held calls needed), per 1,000 agent calls. Null without calls. */
  askedPer1000: number | null;
  asked: number;
  /** Share of calls that named their record, 0 to 1. Null without calls. */
  targetedShare: number | null;
  /** Share of changes whose tool declares how to take them back, 0 to 1. Null without changes. */
  compensableShare: number | null;
  approvals: {
    answered: number;
    lapsed: number;
    /** The answer-time bucket holding the median answer. Null when none were answered. */
    median: string | null;
    meanSeconds: number | null;
    buckets: { label: string; count: number }[];
  };
  shadowHolds: number;
  budget: ShadowBudget;
  agents: AutonomyAgentRow[];
}

/** The report for one org over the last `days` UTC days, today included. */
export async function autonomyReport(store: MeterStore, orgId: string, days: number, opts: { now?: number; budget?: ShadowBudget } = {}): Promise<AutonomyReport> {
  const n = Math.min(Math.max(Math.trunc(days) || 1, 1), REPORT_MAX_DAYS);
  const end = opts.now ?? Date.now();
  const to = utcDay(end);
  const from = utcDay(end - (n - 1) * 86_400_000);
  const rows = await store.read(orgId, from, to);
  return summarize(orgId, from, to, n, rows, opts.budget ?? DEFAULT_SHADOW_BUDGET);
}

/** The report from rows: pure, so a fixture can pin it. */
export function summarize(
  orgId: string,
  from: string,
  to: string,
  days: number,
  rows: Awaited<ReturnType<MeterStore["read"]>>,
  budget: ShadowBudget,
): AutonomyReport {
  const sum = Object.fromEntries(ORG_COLUMNS.map((c) => [c, 0])) as OrgCounts;
  for (const d of rows.days) for (const c of ORG_COLUMNS) sum[c] += Number(d[c] ?? 0);
  const share = (part: number, whole: number) => (whole > 0 ? part / whole : null);
  let median: string | null = null;
  if (sum.answered > 0) {
    let seen = 0;
    for (const b of ANSWER_BUCKETS) {
      seen += sum[b.key as AnswerKey];
      if (seen * 2 >= sum.answered) {
        median = b.label;
        break;
      }
    }
  }
  const byAgent = new Map<string, AutonomyAgentRow>();
  for (const r of rows.agents) {
    const a = byAgent.get(r.agent) ?? { agentId: r.agent, calls: 0, records: 0, sends: 0, deletes: 0, busiestDay: null, daysOverBudget: 0, shadowHolds: 0 };
    a.calls += Number(r.calls);
    a.records += Number(r.records);
    a.sends += Number(r.sends);
    a.deletes += Number(r.deletes);
    a.shadowHolds += Number(r.shadow_holds);
    if (Number(r.records) > 0 && (!a.busiestDay || Number(r.records) > a.busiestDay.records)) a.busiestDay = { day: r.day, records: Number(r.records) };
    if (Number(r.records) > budget.records || Number(r.sends) > budget.sends || Number(r.deletes) > budget.deletes) a.daysOverBudget++;
    byAgent.set(r.agent, a);
  }
  const agents = [...byAgent.values()].sort((a, b) => b.records - a.records || b.calls - a.calls || a.agentId.localeCompare(b.agentId)).slice(0, REPORT_MAX_AGENTS);
  return {
    orgId,
    from,
    to,
    days,
    calls: sum.calls,
    changes: sum.changes,
    decisions: { allowed: sum.allowed, denied: sum.denied, held: sum.held, unavailable: sum.unavailable },
    askedPer1000: sum.calls > 0 ? Math.round((sum.asked / sum.calls) * 1000 * 10) / 10 : null,
    asked: sum.asked,
    targetedShare: share(sum.targeted, sum.calls),
    compensableShare: share(sum.compensable, sum.changes),
    approvals: {
      answered: sum.answered,
      lapsed: sum.lapsed,
      median,
      meanSeconds: sum.answered > 0 ? Math.round(sum.answer_seconds / sum.answered) : null,
      buckets: ANSWER_BUCKETS.map((b) => ({ label: b.label, count: sum[b.key as AnswerKey] })),
    },
    shadowHolds: sum.shadow_holds,
    budget: { ...budget },
    agents,
  };
}
