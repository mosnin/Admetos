import * as z from "zod";
import { ObjectUrn, Ref, parseUrn, type ObjectCard } from "./objects.js";

/**
 * Agent federation (ADR 0055): one view of every agent a person or org has,
 * wherever it runs, built from what the agents' own sources already say.
 *
 * A source is an Admetos app that declares a noun `is: "agent"` (Operate's
 * agents, Podium's agents, Scalar's agent, the agent layer's residents and
 * specialists, Govern's principals) or the agent layer's external sources
 * (OpenAI, Anthropic, Letta, an A2A agent card). Each publishes its own
 * agents' cards on the bus; the bus keeps the newest card per record in the
 * shared graph (specs/events.md); the registry is a read over that graph.
 * Nothing reaches into a product's database.
 *
 * Two directions, one rule each:
 *
 * - **The source is the authority for what an agent is**: whether it exists,
 *   its name, its own status, its health and what it spent there. The
 *   registry never edits a card.
 * - **Admetos is the authority for holds.** An org admin (or the agent's
 *   owner) puts a hold on a record; the bus announces it
 *   (`AGENT_HOLD_TYPES.held`); a source that subscribes pauses or stops the
 *   agent and republishes its card. The effective status is the more
 *   restrictive of the two, so a source cannot talk its way out of a hold and
 *   a hold cannot resurrect an agent its source stopped.
 */

/** Where an agent runs. `admetos` is an Admetos product; the rest are external platforms the agent layer reads. */
export const AGENT_PLATFORMS = ["admetos", "openai", "anthropic", "letta", "a2a", "mcp", "other"] as const;
export type AgentPlatform = (typeof AGENT_PLATFORMS)[number];

/** Bus notices about holds. Published from `adm://events` as actor `system`/`events`, subject the held record's URN. */
export const AGENT_HOLD_TYPES = {
  held: "com.admetos.events.agent.held",
  released: "com.admetos.events.agent.released",
} as const;
/** The filter a source subscribes with to honour holds on its own agents. */
export const AGENT_HOLD_FILTER = "com.admetos.events.agent.*";

/** `pause` can be released; `stop` cannot, by anyone, on the bus or at the source. */
export const AgentHoldKind = z.enum(["pause", "stop"]);
export type AgentHoldKind = z.infer<typeof AgentHoldKind>;

/** Why a hold was put on. A closed list: a reason is a word an approver and a product can branch on, never free text. */
export const AGENT_HOLD_REASONS = ["owner", "admin", "budget", "policy", "incident", "source_unverified"] as const;
export const AgentHoldReason = z.enum(AGENT_HOLD_REASONS);
export type AgentHoldReason = z.infer<typeof AgentHoldReason>;

/**
 * A hold as the bus stores and announces it. `seq` moves forward on every
 * change to the record's hold, so a source applies a notice only when its
 * `seq` is newer than the last one it applied, whatever order the bus
 * delivers in (the rule `membershipChangeApplies` gives roles).
 */
export const AgentHold = z
  .object({
    urn: ObjectUrn,
    kind: AgentHoldKind,
    reason: AgentHoldReason,
    /** Who put it on: an Admetos subject (`usr_…`), or `events` for a rule. */
    by: z.string().min(1).max(128),
    at: z.string().datetime({ offset: true }),
    seq: z.number().int().positive(),
  })
  .strict();
export type AgentHold = z.infer<typeof AgentHold>;

/** `data` of `agent.held`: the hold. Of `agent.released`: the record, who, when, and the seq that ended it. */
export const AgentHeldData = z.object({ hold: AgentHold }).strict();
export const AgentReleasedData = z
  .object({ urn: ObjectUrn, by: z.string().min(1).max(128), at: z.string().datetime({ offset: true }), seq: z.number().int().positive() })
  .strict();
export type AgentHeldData = z.infer<typeof AgentHeldData>;
export type AgentReleasedData = z.infer<typeof AgentReleasedData>;

/** Whether a hold notice with `seq` should be applied over what a source last applied. Equal is a redelivery: not applied again. */
export function holdNoticeApplies(applied: number | null | undefined, seq: number): boolean {
  return applied === null || applied === undefined || seq > applied;
}

/** The notice id for a hold change: the same change always has the same id, so a retried announce is one event. */
export async function agentHoldNoticeId(org: string, urn: string, seq: number): Promise<string> {
  const bytes = new TextEncoder().encode(`agent-hold|${org}|${urn}|${seq}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `hold_${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * How far Admetos reaches an agent, worst to best:
 * - `observed`: the registry sees it; nothing Admetos says reaches it.
 * - `honoured`: its source subscribes to holds and applies them.
 * - `governed`: its calls pass Govern's policy at the gateway (it is a
 *   Govern principal, or the agent layer runs it), and holds reach it too.
 */
export const GOVERNANCE_LEVELS = ["observed", "honoured", "governed"] as const;
export type GovernanceLevel = (typeof GOVERNANCE_LEVELS)[number];

/**
 * Records whose agents act only through the gateway under a Govern identity,
 * as `<app>:<kind>`. The agent layer's external agents are its records too,
 * and are not governed: they run elsewhere.
 */
export const GOVERNED_SOURCES = ["govern:agent", "agents:resident", "agents:specialist"] as const;

function isGoverned(urn: string): boolean {
  const p = parseUrn(urn);
  return p !== null && (GOVERNED_SOURCES as readonly string[]).includes(`${p.app}:${p.kind}`);
}

export type AgentStatus = "active" | "paused" | "stopped";
const STATUS_RANK: Record<AgentStatus, number> = { active: 0, paused: 1, stopped: 2 };
const HOLD_STATUS: Record<AgentHoldKind, AgentStatus> = { pause: "paused", stop: "stopped" };

/** The more restrictive of a source's status and a hold. An unknown source status counts as active. */
export function effectiveStatus(source: AgentStatus | undefined, hold: Pick<AgentHold, "kind"> | null | undefined): AgentStatus {
  const s = source ?? "active";
  if (!hold) return s;
  const h = HOLD_STATUS[hold.kind];
  return STATUS_RANK[h] > STATUS_RANK[s] ? h : s;
}

type AgentCard = Extract<ObjectCard, { is: "agent" }>;

/** One record the graph holds for a source's agent. */
export interface RegistryRecord {
  urn: string;
  app: string;
  card: AgentCard;
  /** The envelope time of the event the card came from (ms). */
  time: number;
}

/** A `same_as` statement between two records, by the owner of `from`. */
export interface RegistryLink {
  from: string;
  to: string;
}

export type Health = "ok" | "degraded" | "failing" | "unknown";
const HEALTH_RANK: Record<Health, number> = { ok: 0, unknown: 1, degraded: 2, failing: 3 };

export const RegistryRecordView = z.object({
  urn: ObjectUrn,
  app: z.string(),
  title: z.string(),
  platform: z.string(),
  sourceStatus: z.enum(["active", "paused", "stopped"]),
  status: z.enum(["active", "paused", "stopped"]),
  health: z.enum(["ok", "degraded", "failing", "unknown"]),
  lastActiveAt: z.string().nullable(),
  governance: z.enum(GOVERNANCE_LEVELS),
  hold: AgentHold.nullable(),
  /** A hold the source has not yet answered by republishing a card at least as restrictive. */
  holdPending: z.boolean(),
  time: z.string(),
});
export type RegistryRecordView = z.infer<typeof RegistryRecordView>;

/**
 * One agent, as one person sees it, across every place it is recorded. `id`
 * is the canonical record: Govern's principal when one is in the group, then
 * the agent layer's, then the smallest URN.
 */
export const RegistryEntry = z.object({
  id: ObjectUrn,
  title: z.string(),
  status: z.enum(["active", "paused", "stopped"]),
  health: z.enum(["ok", "degraded", "failing", "unknown"]),
  lastActiveAt: z.string().nullable(),
  /** The best reach Admetos has on any record of the group: a hold on that record stops the agent. */
  governance: z.enum(GOVERNANCE_LEVELS),
  owner: Ref.nullable(),
  /** This month's spend, per currency, summed over the group's live records. */
  spend: z.array(z.object({ currency: z.string(), micros: z.number().int().nonnegative() })),
  period: z.string(),
  records: z.array(RegistryRecordView),
  /** URNs a record links to with `same_as` that published no card: identities named but not seen. */
  unresolved: z.array(ObjectUrn),
});
export type RegistryEntry = z.infer<typeof RegistryEntry>;

export interface RegistryInput {
  records: readonly RegistryRecord[];
  links: readonly RegistryLink[];
  holds: readonly AgentHold[];
  /** Apps whose installation subscribes to `AGENT_HOLD_FILTER` (or wider) in this org. */
  honouring: ReadonlySet<string>;
  now: number;
}

/** `2026-12` for a time. */
export function spendPeriod(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function canonicalRank(urn: string): number {
  const app = parseUrn(urn)?.app;
  return app === "govern" ? 0 : app === "agents" ? 1 : 2;
}

/**
 * Group the org's agent records into one entry per agent and roll them up.
 * Pure and order-independent: the same records, links and holds give the same
 * entries in the same order whatever order they arrive in.
 *
 * - **Identity** is the transitive closure of `same_as` between agent
 *   records. A link to a URN that published no card still joins the records
 *   that name it (two products naming one Govern agent are one agent), and is
 *   listed as `unresolved`.
 * - **Status** per record is `effectiveStatus(source, hold)`; the entry's is
 *   the most restrictive of its live records', because a stop anywhere is a
 *   stop of the agent.
 * - **Health** is the worst live record's.
 * - **Spend** sums each live record's `spend` for the current period, per
 *   currency. A figure for another month is not this month's and is left out.
 */
export function buildRegistry(input: RegistryInput): RegistryEntry[] {
  const period = spendPeriod(input.now);
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (c !== r) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  const add = (x: string) => {
    if (!parent.has(x)) parent.set(x, x);
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // The smaller root wins, so the result does not depend on the order of the unions.
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  const byUrn = new Map(input.records.map((r) => [r.urn, r]));
  for (const r of byUrn.values()) add(r.urn);
  for (const l of input.links) {
    // Only statements made by an agent record count; anything else is not about identity.
    if (!byUrn.has(l.from) || !ObjectUrn.safeParse(l.to).success) continue;
    add(l.to);
    union(l.from, l.to);
  }
  const holds = new Map<string, AgentHold>();
  for (const h of input.holds) {
    const held = holds.get(h.urn);
    // The newer change wins; two changes with one seq should not exist, and if they do the stricter one wins.
    if (!held || h.seq > held.seq || (h.seq === held.seq && STATUS_RANK[HOLD_STATUS[h.kind]] > STATUS_RANK[HOLD_STATUS[held.kind]])) holds.set(h.urn, h);
  }

  const groups = new Map<string, string[]>();
  for (const urn of parent.keys()) {
    const root = find(urn);
    groups.set(root, [...(groups.get(root) ?? []), urn]);
  }

  const entries: RegistryEntry[] = [];
  for (const members of groups.values()) {
    const records = members
      .map((u) => byUrn.get(u))
      .filter((r): r is RegistryRecord => Boolean(r))
      .sort((a, b) => (a.urn < b.urn ? -1 : 1));
    if (!records.length) continue;
    const unresolved = members.filter((u) => !byUrn.has(u)).sort();
    const views: RegistryRecordView[] = records.map((r) => {
      const hold = holds.get(r.urn) ?? null;
      const sourceStatus = r.card.status ?? "active";
      const status = effectiveStatus(sourceStatus, hold);
      const governance: GovernanceLevel = isGoverned(r.urn)
        ? "governed"
        : input.honouring.has(r.app)
          ? "honoured"
          : "observed";
      return {
        urn: r.urn,
        app: r.app,
        title: r.card.title,
        platform: r.card.platform ?? "admetos",
        sourceStatus,
        status,
        health: r.card.health ?? "unknown",
        lastActiveAt: r.card.lastActiveAt ?? null,
        governance,
        hold,
        holdPending: hold !== null && STATUS_RANK[sourceStatus] < STATUS_RANK[HOLD_STATUS[hold.kind]],
        time: new Date(r.time).toISOString(),
      };
    });
    const canonical = [...members].sort((a, b) => canonicalRank(a) - canonicalRank(b) || (a < b ? -1 : 1))[0]!;
    const named = records.find((r) => r.urn === canonical) ?? records[0]!;
    const spend = new Map<string, number>();
    for (const r of records) {
      const s = r.card.spend;
      if (!s || s.period !== period) continue;
      spend.set(s.currency, (spend.get(s.currency) ?? 0) + s.micros);
    }
    const last = views.map((v) => v.lastActiveAt).filter((t): t is string => t !== null);
    const governance = views.reduce<GovernanceLevel>(
      (best, v) => (GOVERNANCE_LEVELS.indexOf(v.governance) > GOVERNANCE_LEVELS.indexOf(best) ? v.governance : best),
      "observed",
    );
    entries.push({
      id: canonical,
      title: named.card.title,
      status: views.reduce<AgentStatus>((worst, v) => (STATUS_RANK[v.status] > STATUS_RANK[worst] ? v.status : worst), "active"),
      health: views.reduce<Health>((worst, v) => (HEALTH_RANK[v.health] > HEALTH_RANK[worst] ? v.health : worst), "ok"),
      lastActiveAt: last.length ? last.sort().at(-1)! : null,
      governance,
      owner: records.map((r) => r.card.owner).find((o) => o !== undefined) ?? null,
      spend: [...spend.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, micros]) => ({ currency, micros })),
      period,
      records: views,
      unresolved,
    });
  }
  return entries.sort((a, b) => (a.title === b.title ? (a.id < b.id ? -1 : 1) : a.title < b.title ? -1 : 1));
}

/** `POST /v1/agents/holds` on the bus: put a hold on one record. */
export const AgentHoldRequest = z.object({ urn: ObjectUrn, kind: AgentHoldKind, reason: AgentHoldReason }).strict();
export type AgentHoldRequest = z.infer<typeof AgentHoldRequest>;
