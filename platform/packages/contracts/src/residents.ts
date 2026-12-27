import * as z from "zod";
import { ObjectUrn, parseUrn } from "./objects.js";
import { TypeFilter, type EventEnvelope } from "./events.js";
import { Slug } from "./ids.js";
import { ResidentSkill, TiersUsage, skillsProblems } from "./resident-skills.js";

/**
 * Always-on agents hosted by Admetos (ADR 0054), called residents: an agent a
 * person or an org defines once, which keeps running, wakes on events, on a
 * schedule, on a mention or a silence, and acts through the org's MCP gateway
 * as a Govern principal. The agent layer (the first-party app `agents`,
 * ADR 0027) hosts them; its product specialists are residents whose
 * definition the agent layer ships.
 *
 * What a resident is never given: a tool that is not the gateway, a secret,
 * a key it can read, or a way to wake itself. What it always has: a budget,
 * a fence it cannot pass once someone pauses or stops it, and a record of
 * every turn.
 */

/** The agent layer's app id (ADR 0027): residents are its records. */
export const RESIDENTS_APP = "agents";

/** `res_` and 26 lowercase base-36 characters. */
export const ResidentId = z.string().regex(/^res_[0-9a-z]{26}$/);
export type ResidentId = z.infer<typeof ResidentId>;

/** A resident's URN, `urn:admetos:agents:resident:<id>`: the subject of its events and what a mention links to. */
export function residentUrn(id: string): string {
  return `urn:admetos:${RESIDENTS_APP}:resident:${id}`;
}

/**
 * The key Govern provisions a resident's principal under (ADR 0027, A1),
 * within the specialist key pattern: `r-` and the id's 26 characters.
 */
export function residentGovernKey(id: string): string {
  return `r-${id.slice(4)}`;
}

/**
 * Who a resident answers to. A person's resident is theirs in every
 * workspace view and only they manage it; an org's is managed by its owners
 * and admins. A solo account is an org of one, so "mine" and "the org's"
 * name the same person and nothing extra is asked of them.
 */
export const ResidentOwner = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), sub: z.string().min(1).max(128) }).strict(),
  z.object({ kind: z.literal("org") }).strict(),
]);
export type ResidentOwner = z.infer<typeof ResidentOwner>;

/**
 * How a resident reaches a model. Never a key: `byok` names a connection
 * (ADR 0035) or a stored gateway key alias, resolved by the host at call time
 * and never put in the resident's context, its memory, a turn record or an
 * event. `admetos` is metered against the org's wallet.
 */
export const ModelRoute = z
  .object({
    via: z.enum(["admetos", "byok"]),
    /** `<provider>/<model>`, as AI Gateway's unified API names it. */
    model: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}\/[A-Za-z0-9._:-]{1,96}$/),
    /** For `byok`: the connection or key alias to use. Required with `byok`, refused with `admetos`. */
    credential: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).optional(),
  })
  .strict()
  .refine((m) => (m.via === "byok") === (m.credential !== undefined), "byok names a credential; admetos does not");
export type ModelRoute = z.infer<typeof ModelRoute>;

/**
 * What wakes a resident. Closed on purpose: every wake source has a dedupe
 * key, a bound and a test. Nothing else wakes it, and nothing it does wakes
 * it (an event whose actor is this resident is dropped before matching).
 *
 * - `event`: an event the agent layer receives whose type matches `type` and,
 *   if given, whose subject is `subject`.
 * - `schedule`: five-field cron in UTC, no seconds, at most once a minute.
 * - `mention`: a message whose `links` mention the resident's URN, in
 *   `thread` if given. Being named in passing is a mention; nothing in a
 *   message's text is parsed.
 * - `quiet`: the bus's quiet notice (ADR 0039) for a watch the host keeps on
 *   `type` (and `subject`), after `afterSeconds` of silence.
 */
export const Wake = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event"), type: TypeFilter, subject: ObjectUrn.optional() }).strict(),
  z.object({ kind: z.literal("schedule"), cron: z.string().min(9).max(120) }).strict(),
  z.object({ kind: z.literal("mention"), thread: ObjectUrn.optional() }).strict(),
  z
    .object({ kind: z.literal("quiet"), type: TypeFilter, subject: ObjectUrn.optional(), afterSeconds: z.number().int().min(60).max(30 * 24 * 3600) })
    .strict(),
]);
export type Wake = z.infer<typeof Wake>;

/** Most wakes one resident may declare. */
export const MAX_WAKES = 16;

/**
 * A resident's budget. Every limit is a ceiling the host enforces before it
 * spends, with a hard cap no definition can raise (`BUDGET_CEILINGS`).
 * Money is integer micro-dollars, as the wallet counts it (`MICROS_PER_USD`).
 */
export const ResidentBudget = z
  .object({
    turnsPerDay: z.number().int().min(1),
    microsPerDay: z.number().int().min(0),
    stepsPerTurn: z.number().int().min(1),
    toolCallsPerTurn: z.number().int().min(0),
  })
  .strict();
export type ResidentBudget = z.infer<typeof ResidentBudget>;

/** Five dollars a day by default; five hundred is the most any definition may set. */
export const DEFAULT_BUDGET: ResidentBudget = { turnsPerDay: 100, microsPerDay: 5_000_000, stepsPerTurn: 8, toolCallsPerTurn: 6 };
export const BUDGET_CEILINGS: ResidentBudget = { turnsPerDay: 2_000, microsPerDay: 500_000_000, stepsPerTurn: 32, toolCallsPerTurn: 25 };

/** Whether a budget is within the ceilings. */
export function budgetProblems(b: ResidentBudget): string[] {
  return (Object.keys(BUDGET_CEILINGS) as (keyof ResidentBudget)[]).filter((k) => b[k] > BUDGET_CEILINGS[k]).map((k) => `${k} over ${BUDGET_CEILINGS[k]}`);
}

/**
 * The most a resident may do without a person: the loop contract's ceiling
 * (ADR 0034 decision 2). `propose` turns every write into a suggestion;
 * `act_with_approval` sends writes and lets the gateway hold what Govern
 * holds; `act` is the same with no extra hold of its own. Govern and the
 * floor still apply to every call whatever this says, and only a person may
 * set `act`.
 */
export const AUTONOMY = ["propose", "act_with_approval", "act"] as const;
export const Autonomy = z.enum(AUTONOMY);
export type Autonomy = z.infer<typeof Autonomy>;

/** A resident's definition: what a person writes. Versioned by the hash of its canonical JSON. */
export const ResidentSpec = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** What it is for, in a sentence or a page. Its system prompt. */
    instructions: z.string().min(1).max(16_384),
    owner: ResidentOwner,
    model: ModelRoute,
    wakes: z.array(Wake).max(MAX_WAKES),
    budget: ResidentBudget.default(DEFAULT_BUDGET),
    autonomy: Autonomy.default("propose"),
    /** Gateway tools it may list, `<app>_<tool>` or `<app>_*`. Narrows what the gateway offers; never widens it. */
    tools: z.array(z.string().regex(/^[a-z][a-z0-9-]*_([a-z0-9_]+|\*)$/)).max(64).default([]),
    /**
     * A cheaper route for triage (ADR 0077): a turn woken by an event, a
     * schedule or a silence starts on it with read-only tools and either ends
     * there or escalates to `model`, the work route. Absent: every step runs
     * on `model`, exactly as before.
     */
    triage: ModelRoute.optional(),
    /** Playbooks a person accepted (ADR 0077), listed by name and description and loaded on demand. */
    skills: z.array(ResidentSkill).optional(),
    /** Reflect on finished work and propose skills for a person to accept (ADR 0077). Off unless set. */
    reflect: z.boolean().optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    for (const p of skillsProblems(s.skills ?? [])) ctx.addIssue({ code: "custom", path: ["skills"], message: p });
  });
export type ResidentSpec = z.infer<typeof ResidentSpec>;

/**
 * Lifecycle. `draft` until a person activates it; `paused` holds it with its
 * state and wakes kept (wakes that arrive while paused are dropped, not
 * queued); `stopped` is final. Every move off `active` bumps the fence
 * (`epoch`), so a turn already running cannot send another effect.
 */
export const RESIDENT_STATES = ["draft", "active", "paused", "stopped"] as const;
export type ResidentState = (typeof RESIDENT_STATES)[number];

export const RESIDENT_TRANSITIONS = ["activate", "pause", "resume", "stop"] as const;
export type ResidentTransition = (typeof RESIDENT_TRANSITIONS)[number];

/** Why a resident stopped running. `budget` is not here: an exhausted budget rests a resident until the next day, it does not pause it. */
export const PAUSE_REASONS = ["owner", "admin", "govern", "revoked", "hold", "runaway", "removed"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

const MOVES: Record<ResidentTransition, { from: readonly ResidentState[]; to: ResidentState }> = {
  activate: { from: ["draft"], to: "active" },
  pause: { from: ["active"], to: "paused" },
  resume: { from: ["paused"], to: "active" },
  stop: { from: ["draft", "active", "paused"], to: "stopped" },
};

/** The state a transition leads to, or null when it is not allowed from `state`. */
export function nextState(state: ResidentState, t: ResidentTransition): ResidentState | null {
  const m = MOVES[t];
  return m.from.includes(state) ? m.to : null;
}

/**
 * Who may make a move. `activate` and `resume` need a person: a machine never
 * starts an agent (the principle that the system never changes itself
 * silently). `pause` and `stop` may come from anyone allowed to manage it and
 * from the platform (Govern, Accounts, a hold, the runaway guard): the safe
 * direction is always open.
 */
export function transitionNeedsPerson(t: ResidentTransition): boolean {
  return t === "activate" || t === "resume";
}

/** Events the agent layer publishes about residents. Ids, counts and a card; never instructions, prompts, model output or tool arguments. */
export const RESIDENT_EVENT_TYPES = {
  created: "com.admetos.agents.resident.created",
  updated: "com.admetos.agents.resident.updated",
  activated: "com.admetos.agents.resident.activated",
  paused: "com.admetos.agents.resident.paused",
  resumed: "com.admetos.agents.resident.resumed",
  stopped: "com.admetos.agents.resident.stopped",
  turnCompleted: "com.admetos.agents.turn.completed",
  turnFailed: "com.admetos.agents.turn.failed",
} as const;

/**
 * What can wake a resident's turn: the four declared wakes, a person's
 * summons, the answer to a question it asked (ADR 0071), and a message in its
 * home conversation (ADR 0076). A resident declares neither of the last two:
 * asking is what subscribes it to an answer, and a person choosing it in
 * Messaging is what brings it messages.
 */
export const WAKE_KINDS = ["event", "schedule", "mention", "quiet", "summons", "answer", "message"] as const;
export type WakeKind = (typeof WAKE_KINDS)[number];

/**
 * Where a wake's record came from, when it came from outside the workspace's
 * own people and agents (ADR 0071 decision 13): an `app` and a `tool` for the
 * taint label every gateway call then carries, or null. Read from the envelope
 * alone, never from the text, and wrong only on the careful side.
 *
 * 1. A `from` link: the record was made from another record (an action item
 *    from a call, a task taken in from another app's item or a form answer).
 *    Its words were copied from that record, which the envelope cannot show a
 *    member wrote: a call holds whoever dialled in. The label names the first
 *    such record's app and kind.
 * 2. The subject is a held call's approval (`call_approval`, ADR 0026): its
 *    card is drawn from the arguments of the call it holds.
 * 3. A `system` actor that names another app than the publisher: the
 *    publisher acted for that app (intake), so the record is that app's words.
 *
 * Anything else (a member's task, an agent's comment, a schedule, the bus's
 * own notices) is the workspace's own, and is not labelled.
 */
export function wakeProvenance(e: Pick<EventEnvelope, "source" | "subject" | "actortype" | "actorid" | "data">): { app: string; tool: string } | null {
  const publisher = /^adm:\/\/([a-z][a-z0-9-]*)/.exec(e.source)?.[1] ?? "events";
  const links = (e.data as { links?: unknown } | undefined)?.links;
  if (Array.isArray(links)) {
    for (const l of links) {
      if (!l || typeof l !== "object" || (l as { rel?: unknown }).rel !== "from") continue;
      const urn = (l as { urn?: unknown }).urn;
      const parsed = typeof urn === "string" ? parseUrn(urn) : null;
      return parsed ? { app: parsed.app, tool: parsed.kind } : { app: publisher, tool: "from" };
    }
  }
  const subject = e.subject ? parseUrn(e.subject) : null;
  if (subject?.kind === "call_approval") return { app: subject.app, tool: subject.kind };
  if (e.actortype === "system" && e.actorid !== publisher) return { app: Slug.safeParse(e.actorid).success ? e.actorid : publisher, tool: "intake" };
  return null;
}

/** How a turn ended. `fenced`: paused or stopped while it ran; nothing after the fence was sent. */
export const TURN_OUTCOMES = ["completed", "failed", "fenced", "resting", "indeterminate"] as const;
export type TurnOutcome = (typeof TURN_OUTCOMES)[number];

/** `data` of `turn.completed` / `turn.failed`. Counts only. */
export const TurnEventData = z
  .object({
    resident: ResidentId,
    turn: z.string().regex(/^trn_[0-9a-z]{26}$/),
    /** The first wake the turn consumed. */
    wake: z.enum(WAKE_KINDS),
    /** How many wakes it consumed, oldest first (ADR 0071). Absent: one. */
    wakes: z.number().int().min(1).max(16).optional(),
    outcome: z.enum(TURN_OUTCOMES),
    steps: z.number().int().nonnegative(),
    toolCalls: z.number().int().nonnegative(),
    micros: z.number().int().nonnegative(),
    /** Steps and spend per model tier, for a resident with a triage route (ADR 0077). */
    tiers: TiersUsage.optional(),
  })
  .strict();
export type TurnEventData = z.infer<typeof TurnEventData>;

/**
 * The key an effect (one tool call) is sent with, derived from the turn and
 * the step, so a turn that is retried after a crash names the same call the
 * same way and the gateway and the app can tell it is a repeat.
 */
export async function effectKey(resident: string, turn: string, step: number): Promise<string> {
  const bytes = new TextEncoder().encode(`effect|${resident}|${turn}|${step}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `eff_${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Where a call's idempotency key travels on `tools/call`: `params._meta[IDEMPOTENCY_META]`. */
export const IDEMPOTENCY_META = "com.admetos/idempotency-key";

/** The agent layer's resident API origin. */
export const RESIDENTS_URL = "https://agents.admetos.org";

/** What the resident API shows of one resident. `instructions` and `memory` only to the people who manage it. */
export interface ResidentView {
  id: string;
  urn: string;
  name: string;
  owner: ResidentOwner;
  state: ResidentState;
  pauseReason?: PauseReason;
  autonomy: Autonomy;
  model: ModelRoute;
  wakes: Wake[];
  budget: ResidentBudget;
  tools: string[];
  version: number;
  health: "ok" | "degraded" | "failing" | "unknown";
  usage: { day: string; turnsToday: number; microsToday: number; month: string; microsMonth: number; tiers?: TiersUsage };
  /** Its triage route, when it names one (ADR 0077). */
  triage?: ModelRoute;
  /** Whether it reflects on finished work and proposes skills (ADR 0077). */
  reflect?: boolean;
  /** The skills a person accepted, by name and description. The bodies only to the people who manage it. */
  skills?: { name: string; description: string; body?: string }[];
  /** Skill proposals waiting on a person (ADR 0077). */
  proposals?: number;
  lastActiveAt?: string;
  nextWakeAt?: string;
  /** Govern's id for its principal, once activated. */
  agentId?: string;
  pending: number;
  running: boolean;
  /** The question it is waiting on, if any (ADR 0071): it takes no turn until it is answered or expires. */
  asking?: { question: string; to: string; expiresAt: string };
  instructions?: string;
  memory?: string;
}

/** One turn as the resident API lists it: counts, outcome and the calls made (tool names and states, never arguments). */
export interface ResidentTurnView {
  turn: { id: string; wake: string; wakes?: { key: string; kind: string }[]; state: "running" | TurnOutcome; steps: number; toolCalls: number; micros: number; startedAt: number; endedAt?: number; traceId: string; note?: string };
  effects: { key: string; tool: string; state: "sending" | "done" | "failed" | "indeterminate" | "proposed"; at: number }[];
}
