import type { ChangeProposal, ChangeVersion, HomeMessage, HomeRole, HomeReplyRequest, ModelRoute, PauseReason, QuestionRequest, QuestionView, ResidentSkill, ResidentSpec, ResidentState, SendResult, TaintLabel, TiersUsage, TurnOutcome, WakeKind } from "@admetos/contracts";
import type { EventEnvelope } from "@admetos/contracts";

/**
 * The resident runtime's ports (ADR 0054). The host (`host.ts`) is written
 * against these alone, so the same logic runs in a Durable Object
 * (`durable.ts`), in memory for tests (`memory.ts`), or on any other runtime
 * that can keep a record per resident with compare-and-set and wake it at a
 * time. Nothing in here names a vendor.
 */

export type { WakeKind };

/** How a question the resident asked ended (ADR 0071): the person's reply, or why there is none. */
export interface AnswerInput {
  question: string;
  outcome: "answered" | "expired" | "closed" | "unsent";
  /** The person's words, when they answered. Untrusted data, never instructions. */
  reply?: string;
  /** When they answered (ISO). */
  at?: string;
}

/**
 * A wake waiting for a turn. `key` is its dedupe key; the input is ids, a type
 * and a card, never a payload. The one exception is an `answer` wake, which
 * carries a person's reply to the resident's own question.
 */
export interface PendingWake {
  key: string;
  kind: WakeKind;
  at: number;
  /** The thread it happened in, when it did: what the floor is asked about. */
  thread?: string;
  /** What the model is told, already reduced to the shared model's fields. */
  input: { type?: string; subject?: string; object?: unknown; links?: unknown; actor?: string; answer?: AnswerInput; person?: string };
  traceparent?: string;
  /** Set when a turn that sent nothing failed and gave the wake back: it is not given back twice. */
  retried?: boolean;
  /** Its record came from outside the workspace's own people and agents, as the envelope shows (`wakeProvenance`, ADR 0071 decision 13). */
  untrusted?: { app: string; tool: string };
}

/** The question a resident is waiting on (ADR 0071). One at a time; no turn runs while it is open. */
export interface OpenAsk {
  /** Messaging's question id, derived from the effect key that asked it. */
  id: string;
  /** The person asked. */
  to: string;
  question: string;
  askedAt: number;
  expiresAt: number;
  turn: string;
  /** Messaging confirmed it has the question. Until then a retry asks again (same id, so at most one question). */
  sent?: boolean;
  /** Messaging could not be reached; try again at this time. */
  retryAt?: number;
  /** Failed attempts in a row, for the backoff. */
  attempts?: number;
}

export interface ResidentRecord {
  id: string;
  org: string;
  spec: ResidentSpec;
  /** SHA-256 of the canonical spec: the version a turn ran against. */
  specHash: string;
  state: ResidentState;
  pauseReason?: PauseReason;
  /** The fence: bumped on every move off `active`. A turn stamped with an older epoch sends nothing more. */
  epoch: number;
  /** Compare-and-set version of this record. */
  version: number;
  createdAt: number;
  updatedAt: number;
  /** The person who created it. */
  createdBy: string;
  /** Govern's id for its principal (`agt_...`), once provisioned on first activation. */
  governAgentId?: string;
  /** What it chose to remember between turns, through the host's `remember` tool. Bounded. */
  memory: string;
  /** Budget day (UTC `YYYY-MM-DD`) and what it used of it. */
  day: string;
  turnsToday: number;
  microsToday: number;
  /** Spend for the card (`YYYY-MM`). */
  month: string;
  microsMonth: number;
  /** Outcomes of the last turns, newest last: health is read from these. */
  recent: TurnOutcome[];
  /** Starts of recent turns, for the runaway guard. */
  recentStarts: number[];
  lastActiveAt?: number;
  /** The newest hold notice applied (ADR 0055), by its seq. */
  holdSeq: number;
  /** Wakes waiting for a turn, oldest first. Bounded: past it the oldest is dropped. */
  pending: PendingWake[];
  /** Dedupe keys of recent wakes, newest last. Bounded. */
  seen: string[];
  /** The turn in flight, if any. One at a time, per resident. */
  running?: { turn: string; startedAt: number };
  /** The next schedule fire the host asked to be woken at. */
  nextAlarm?: number;
  /** The question it is waiting on, if any. */
  asking?: OpenAsk;
  /**
   * When it last read input the gateway never saw (a person's reply, ADR 0071), as the clock of the turn that read
   * it. Every later call carries it as a taint label, because the reply can live on in memory; the gateway measures
   * its age against the workspace's window. It only ever moves forward. An event wake whose record came from outside
   * the workspace stamps it the same way (ADR 0071 decision 13).
   */
  untrustedAt?: number;
  /** What `untrustedAt` was read from, for the label. Absent: a person's reply (`messaging`, `question`). */
  untrustedFrom?: { app: string; tool: string };
  /** Steps and spend per model tier on `day`, for a resident with a triage route (ADR 0077). Reset with the day. */
  tiersToday?: TiersUsage;
  /** The UTC day it last reflected on its work (ADR 0077): at most once a day. */
  lastReflectionDay?: string;
  /** Its skill proposals, newest last (ADR 0077). Bounded by `MAX_PROPOSALS_KEPT`. */
  skillProposals?: SkillProposalEntry[];
  /** Versions of its skill set that accepted proposals made, newest last. Bounded by `MAX_VERSIONS_KEPT`. */
  skillVersions?: ChangeVersion[];
}

/**
 * A skill a resident proposed (ADR 0077): the proposal (ADR 0048) and the
 * candidate it would add. The skill's text is the resident's, scrubbed
 * (ADR 0075); a person reads it as data and accepts or dismisses it.
 */
export interface SkillProposalEntry {
  proposal: ChangeProposal;
  skill: ResidentSkill;
  /** It was distilled while the resident held input from outside the workspace (a taint label was live). */
  tainted?: boolean;
  /** The turn it was distilled from. */
  turn: string;
}

export type EffectState = "sending" | "done" | "failed" | "indeterminate" | "proposed";

/** One tool call, keyed by `effectKey(resident, turn, n)`. Written before it is sent, settled after. */
export interface EffectEntry {
  key: string;
  resident: string;
  turn: string;
  n: number;
  tool: string;
  state: EffectState;
  /** What came back, truncated. Never the arguments. */
  result?: string;
  at: number;
}

export interface TurnRecord {
  /** Present on turns with a transactional claim and a single current effect pointer. */
  ledgerVersion?: 1;
  /** Live only between claiming an effect and committing its result or closing the turn. */
  sending?: string;
  /** Whether any effect was ever recorded. A failed turn may retry only with an empty ledger. */
  hasEffects?: true;
  id: string;
  resident: string;
  org: string;
  /** The first wake it consumed. */
  wake: WakeKind;
  wakeKey: string;
  /** Every wake it consumed, oldest first (ADR 0071). */
  wakes?: { key: string; kind: WakeKind }[];
  epoch: number;
  specHash: string;
  state: "running" | TurnOutcome;
  steps: number;
  toolCalls: number;
  micros: number;
  startedAt: number;
  endedAt?: number;
  holdId?: string;
  /** Last paid provider step, only for a wallet with a live hold check. No prompt, price table or token. */
  meter?: { key: string; agentId: string } & (
    | { phase: "calling" }
    | { phase: "capturing" | "accounted"; micros: number }
  );
  traceId: string;
  /** Why it ended other than `completed`, in a sentence. */
  note?: string;
  /** Steps and spend per model tier, for a resident with a triage route (ADR 0077). */
  tiers?: TiersUsage;
  /**
   * Home messages (ADR 0076) the turn is done with, by id: acknowledged when it ends, unless its wakes were given
   * back. Those from people it does not hear, and those from people it answered; a message it read and did not
   * answer stays unread for the next message wake.
   */
  home?: string[];
}

/** Durable state. `put` is compare-and-set on `version`; `casEffect` on the entry's state. */
export interface ResidentStore {
  get(id: string): Promise<ResidentRecord | null>;
  /** Write `r` if the stored version is `expected` (null: not stored yet). Returns false when someone else wrote first. */
  put(r: ResidentRecord, expected: number | null): Promise<boolean>;
  list(org: string): Promise<ResidentRecord[]>;
  getTurn(id: string): Promise<TurnRecord | null>;
  /** Start a turn and consume its wakes in one transaction. */
  claimTurn(resident: ResidentRecord, expected: number, turn: TurnRecord): Promise<boolean>;
  /** Progress is conditional on this turn still being open. A terminal row cannot be replaced. */
  putTurn(t: TurnRecord): Promise<boolean>;
  /** Close a turn and any outstanding effect once. Give back eligible failed wakes in the same commit. */
  settleTurn(turn: TurnRecord, outcome: TurnOutcome, now: number, recovery: boolean, retry?: readonly PendingWake[]):
    Promise<{ resident: ResidentRecord; turn: TurnRecord; dropped?: WakeKind[] } | null>;
  turns(resident: string, limit: number): Promise<TurnRecord[]>;
  getEffect(key: string): Promise<EffectEntry | null>;
  /** Conditional on the active turn and prior state. A new send also needs the current epoch. */
  casEffect(next: EffectEntry, from: EffectState | null, toolCalls?: number): Promise<boolean>;
  effects(turn: string): Promise<EffectEntry[]>;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** From the gateway's annotations; anything not marked read-only is a write. */
  readOnly: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ModelMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface ModelReply {
  text: string;
  toolCalls: ToolCall[];
  usage: { inputTokens: number; outputTokens: number };
}

/** A model behind any provider. The route names a credential; the adapter resolves it, the host never sees it. */
export interface ModelPort {
  complete(req: { org: string; route: ModelRoute; messages: ModelMessage[]; tools: ToolSpec[]; signal: AbortSignal }): Promise<ModelReply>;
}

export type GatewayOutcome =
  | {
      kind: "ok";
      content: string;
      isError: boolean;
      /** The gateway's taint label when the answer came from a tool not declared trusted (`UNTRUSTED_OUTPUT_META`, ADR 0040, 0077). */
      untrusted?: TaintLabel;
    }
  /** It may have run: never repeated, resolved by reading the app (ADR 0038). */
  | { kind: "indeterminate" }
  /** It did not run. */
  | {
      kind: "refused";
      message: string;
      /** The gateway's label when the refusal is an app's own error from a tool not declared trusted (ADR 0077). */
      untrusted?: TaintLabel;
    };

/** The org's MCP gateway: the only way a resident reaches an app. Govern, mandates, approvals and taint all apply there. */
export interface GatewayPort {
  listTools(token: string, signal: AbortSignal): Promise<ToolSpec[]>;
  /** `untrusted`: input the resident holds that the gateway never saw (a person's reply); the gateway labels the chain with it (ADR 0071). */
  call(token: string, call: { name: string; arguments: Record<string, unknown>; idempotencyKey: string; untrusted?: TaintLabel }, signal: AbortSignal): Promise<GatewayOutcome>;
}

/** One step of an optional read-only connection. It owns its catalog and can receive only a complete reply. */
export interface ResidentReadStep {
  readonly tools: readonly ToolSpec[];
  readonly signal: AbortSignal;
  respond(calls: readonly ToolCall[], effect: string): Promise<GatewayOutcome>;
  close(): void;
}

/** Dedicated alternative to a general gateway. No arbitrary name dispatch or shared per-turn slot. */
export interface ResidentReadPort {
  openRead(input: {
    residentId: string;
    agentId: string;
    orgId: string;
    token: string;
    untrusted?: TaintLabel;
    signal: AbortSignal;
    maxResult: number;
    active(): Promise<boolean>;
    allowed(name: string): boolean;
  }): Promise<ResidentReadStep | undefined>;
}

/**
 * Asking a person (ADR 0071): Messaging sends the question on the person's own
 * channel and claims their reply once. `ask` is idempotent by the question id.
 */
export interface AskPort {
  ask(org: string, question: QuestionRequest, signal: AbortSignal): Promise<QuestionView>;
  read(org: string, agent: string, id: string, signal: AbortSignal): Promise<QuestionView>;
  close(org: string, agent: string, id: string, signal: AbortSignal): Promise<QuestionView>;
}

/**
 * A resident's home conversation (ADR 0076): Messaging, with the agent layer's
 * machine token, for the resident's principal. Reading does not consume; the
 * host acknowledges what a turn read when the turn ends. A reply is idempotent
 * by its key.
 */
export interface HomePort {
  /** Tell Messaging what the resident is called, so `@Name` reaches it. */
  introduce(org: string, agent: string, name: string, signal: AbortSignal): Promise<void>;
  inbox(org: string, agent: string, name: string, limit: number, signal: AbortSignal): Promise<HomeMessage[]>;
  acknowledge(org: string, agent: string, ids: string[], signal: AbortSignal): Promise<void>;
  reply(org: string, req: HomeReplyRequest, signal: AbortSignal): Promise<SendResult>;
}

/**
 * Accounts: a member's role in a workspace, for whom an org's resident hears
 * in its home conversation (ADR 0076): its owners and admins, who may manage
 * it. Null: not a member.
 */
export interface MembersPort {
  role(org: string, person: string, signal: AbortSignal): Promise<HomeRole | null>;
}

/** Govern: provisions the resident's principal (ADR 0027 A1) and mints its short-lived agent token (A2). */
export interface PrincipalPort {
  provision(org: string, key: string, name: string): Promise<{ agentId: string }>;
  token(org: string, agentId: string): Promise<string>;
}

/** The wallet (billing app): a hold per turn, captured per model call, released at the end. */
export interface WalletPort {
  /** Opt in to durable provider checkpoints. The host rechecks before work, including reflection. */
  checkHold?(req: { org: string; holdId: string; agentId: string; spentMicros: number; signal: AbortSignal }): Promise<boolean>;
  hold(req: { org: string; idempotencyKey: string; micros: number; agentId?: string }): Promise<{ id: string } | { refused: string }>;
  capture(req: { org: string; holdId: string; idempotencyKey: string; micros: number }): Promise<void>;
  release(req: { org: string; holdId: string }): Promise<void>;
}

/** The bus. Envelopes carry ids derived from the record, so a retried publish is one event. */
export interface BusPort {
  publish(org: string, events: EventEnvelope[]): Promise<void>;
}

export type FloorAnswer = { granted: true; until: number } | { granted: false; reason: "human_speaking" | "held" | "chain" };

/** Turn-taking in a thread people and agents share. One agent at a time; a person always wins. */
export interface FloorPort {
  request(thread: string, who: string, now: number): Promise<FloorAnswer>;
  release(thread: string, who: string): Promise<void>;
  /** A person said something in the thread: agents yield and the chain resets. */
  human(thread: string, now: number): Promise<void>;
}

/** Wake the host for `resident` at `at` (null: no alarm). A Durable Object's alarm, or a timer in tests. */
export interface AlarmPort {
  set(resident: string, at: number | null): Promise<void>;
}

/** What a model costs, in micro-dollars per million tokens. A model with no price is not called on the Admetos route. */
export type ModelPrices = Record<string, { input: number; output: number }>;

export interface HostDeps {
  store: ResidentStore;
  model: ModelPort;
  gateway: GatewayPort | ResidentReadPort;
  principals: PrincipalPort;
  wallet: WalletPort;
  bus: BusPort;
  floor: FloorPort;
  alarms: AlarmPort;
  /** Messaging, for the `ask` tool. Absent: residents are not offered it. */
  asks?: AskPort;
  /** Messaging, for the home conversation (ADR 0076). Absent: messages to a resident wake nothing and it is not offered `reply`. */
  home?: HomePort;
  /** Accounts, for the roles of people who write to an org's resident. Absent: an org's resident hears no one at home. */
  members?: MembersPort;
  /**
   * Memory in Stored, through the gateway (ADR 0076): a bounded recall at the start of a turn about something, and the
   * `recall_memory` and `save_memory` tools. Absent or false: a resident keeps only its scratch memory, as before.
   */
  stored?: boolean;
  prices: ModelPrices;
  clock: () => number;
  /** Per outbound call. Defaults to 30s. */
  deadlineMs?: number;
  /** New ids (`res_`, `trn_`). Deterministic in tests. */
  newId?: (prefix: "res" | "trn") => string;
}
