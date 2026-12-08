/**
 * The event safety kit (ADR 0024): what every product and agent uses when it
 * reacts to an event, so that agents waking on each other's events cannot
 * storm or loop. Pure decision functions and small state machines, plus two
 * storage ports with a memory adapter and a Durable Object adapter. Nothing
 * here calls a model or the network on its own.
 *
 *   deriveEvent        stamp causation, hop count, correlation, origin chain,
 *                      trace and an idempotency key from the triggering
 *                      event; refuse (a typed code, never a throw) past the
 *                      hop limit or when the event would close a cycle
 *   DedupeStore        process each delivery once (begin, complete, abandon);
 *                      memory and Durable Object adapters
 *   Coalescer          per-subject debounce: the last event in a window wins,
 *                      with a maximum wait
 *   FanInBarrier       wait for N related events, or a timeout, then fire once
 *   reactionBudget     per-pair and per-org budgets on the RateLimiter port (ADR 0023)
 *   conditionHolds,
 *   FlapGuard          threshold monitors with a dead band (Operate's rule)
 *   checkLoop          repeated-trigger and runaway breaker (Everest's loop guard)
 *   SubjectSequencer   release a subject's events in `subjectseq` order
 *
 * Lineage: the loop guard is Everest's `events/loop-guard.ts`; the dead band
 * is Operate's `situation.ts`; process-once is Operate's `_idempotency.ts`
 * applied to deliveries. The numbers are the agent layer's starting defaults.
 */
import {
  DEFAULT_HOP_LIMIT,
  MAX_HOP_LIMIT,
  chainAfter,
  closesCycle,
  formatOriginChain,
  stableHash,
  type ChainRefusal,
  type EventEnvelope,
} from "@admetos/contracts";
import { createEvent, type NewEvent } from "./events.js";
import { tierFor, type LimitPolicy, type RateDecision, type RateLimiter } from "./ratelimit.js";

// ---- deriving an event from the one that caused it -------------------------

/** What the reaction says. Org, causation, hop, correlation and chain come from the trigger. */
export type DerivedInput = Omit<NewEvent, "orgid" | "causationid" | "hopcount" | "correlationid" | "originchain" | "subjectseq"> & {
  /** Defaults to the trigger's org. Another org needs a consent grant at the bus, as any event does. */
  orgid?: string;
};

export interface DeriveOptions {
  /** The org's hop limit, when it is known to differ from `DEFAULT_HOP_LIMIT`. The bus enforces its own copy. */
  hopLimit?: number;
  /**
   * Tells apart two derived events of the same type, actor and subject from
   * one trigger. Part of the idempotency key: without it they would be one.
   */
  key?: string;
}

export type Derived =
  | { ok: true; event: EventEnvelope }
  | { ok: false; code: ChainRefusal; hop: number; limit: number };

/** The hop limit an org may set, clamped: 1 to `MAX_HOP_LIMIT`. */
export function clampHopLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isInteger(limit)) return DEFAULT_HOP_LIMIT;
  return Math.min(MAX_HOP_LIMIT, Math.max(1, limit));
}

/**
 * The idempotency key of a derived event: the same trigger, actor, type,
 * subject and `key` always give the same key, so a reaction to a redelivered
 * trigger is stored once by the bus however often it is emitted. 128 bits.
 */
export function derivedKey(trigger: Pick<EventEnvelope, "orgid" | "id">, input: { actortype: string; actorid: string; type: string; subject?: string | undefined }, key = ""): string {
  const text = [trigger.orgid, trigger.id, input.actortype, input.actorid, input.type, input.subject ?? "", key].join("\u0000");
  return `drv_${stableHash(`a\u0000${text}`)}${stableHash(`b\u0000${text}`)}`;
}

/**
 * Build the event a reaction to `trigger` publishes. Stamps `causationid`
 * (the trigger), `hopcount` (one more), `correlationid` (the chain's origin),
 * `originchain` (the trigger's ancestors, then the trigger), an idempotency
 * key and the trace (the active one, else a child span of the trigger's).
 * Refuses, as a value, when the hop would pass the limit or when the same
 * actor already did the same type of thing to the same subject in this chain.
 */
export function deriveEvent(trigger: EventEnvelope, input: DerivedInput, opts: DeriveOptions = {}): Derived {
  const limit = clampHopLimit(opts.hopLimit);
  const hop = (trigger.hopcount ?? 0) + 1;
  if (hop > limit) return { ok: false, code: "hop_limit", hop, limit };
  const chain = chainAfter(trigger);
  if (closesCycle(input, chain)) return { ok: false, code: "cycle", hop, limit };
  const traceparent = input.traceparent ?? activeTraceparent() ?? childSpan(trigger.traceparent);
  const event = createEvent({
    ...input,
    orgid: input.orgid ?? trigger.orgid,
    causationid: trigger.id,
    correlationid: trigger.correlationid ?? trigger.id,
    hopcount: hop,
    originchain: formatOriginChain(chain),
    idempotencykey: input.idempotencykey ?? derivedKey(trigger, input, opts.key),
    ...(traceparent ? { traceparent } : {}),
  });
  return { ok: true, event };
}

function activeTraceparent(): string | undefined {
  const read = (globalThis as Record<symbol, unknown>)[Symbol.for("@admetos/sdk/trace.currentTraceparent")];
  return typeof read === "function" ? (read as () => string | undefined)() : undefined;
}

/** The trigger's trace with a fresh span id, so the reaction is one more span of the same trace. */
function childSpan(traceparent: string | undefined): string | undefined {
  const m = traceparent ? /^([0-9a-f]{2})-([0-9a-f]{32})-[0-9a-f]{16}-([0-9a-f]{2})$/.exec(traceparent) : null;
  if (!m) return undefined;
  const span = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${m[1]}-${m[2]}-${span === "0000000000000000" ? "0000000000000001" : span}-${m[3]}`;
}

// ---- process each delivery once ---------------------------------------------

/**
 * What `begin` found: `started` (this caller holds the key and must
 * `complete` or `abandon` it), `busy` (another caller holds it and its lease
 * has not lapsed) or `done` (already completed; skip).
 */
export type DedupeState = "started" | "busy" | "done";

/**
 * Dedupe across redeliveries, at least once in and exactly once out. A
 * started key carries a lease, so a caller that crashes mid-way leaves the
 * key to the next delivery once the lease lapses instead of losing the work.
 */
export interface DedupeStore {
  begin(key: string, leaseMs: number): Promise<DedupeState>;
  /** Mark done; remembered for `keepMs`, which must outlast the redelivery window. */
  complete(key: string, keepMs: number): Promise<void>;
  /** Give the key back after a failure, so a redelivery may try again. */
  abandon(key: string): Promise<void>;
}

export const DEFAULT_LEASE_MS = 60_000;
/** Longer than the bus's whole retry window, and its outbox re-drain. */
export const DEFAULT_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** The rule both adapters run. Entries are `{ done, until }`; a lapsed entry is absent. */
class DedupeTable {
  private readonly rows = new Map<string, { done: boolean; until: number }>();
  constructor(private readonly maxKeys = 100_000) {}

  begin(key: string, leaseMs: number, now: number): DedupeState {
    const row = this.rows.get(key);
    if (row && row.until > now) return row.done ? "done" : "busy";
    if (this.rows.size >= this.maxKeys) this.sweep(now);
    this.rows.set(key, { done: false, until: now + leaseMs });
    return "started";
  }
  complete(key: string, keepMs: number, now: number): void {
    this.rows.set(key, { done: true, until: now + keepMs });
  }
  abandon(key: string): void {
    const row = this.rows.get(key);
    if (row && !row.done) this.rows.delete(key);
  }
  sweep(now: number): void {
    for (const [k, r] of this.rows) if (r.until <= now) this.rows.delete(k);
    // Still full of live keys: drop the oldest. Their redeliveries run again, which processOnce allows for.
    while (this.rows.size >= this.maxKeys) this.rows.delete(this.rows.keys().next().value!);
  }
}

/** One process's dedupe table. For tests, local runs and a single long-lived worker. */
export function memoryDedupeStore(opts: { now?: () => number; maxKeys?: number } = {}): DedupeStore {
  const table = new DedupeTable(opts.maxKeys);
  const now = opts.now ?? Date.now;
  return {
    async begin(key, leaseMs) {
      return table.begin(key, leaseMs, now());
    },
    async complete(key, keepMs) {
      table.complete(key, keepMs, now());
    },
    async abandon(key) {
      table.abandon(key);
    },
  };
}

/** The part of a Durable Object namespace binding the adapters use (`DurableObjectNamespace` fits it). */
export interface ObjectNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(input: string, init?: RequestInit): Promise<Response> };
}

async function callObject(namespace: ObjectNamespace, scope: string, path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const stub = namespace.get(namespace.idFromName(scope) as never);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("safety object timed out")), timeoutMs);
  });
  try {
    const res = await Promise.race([
      stub.fetch(`https://safety.invalid/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      deadline,
    ]);
    if (!res.ok) throw new Error(`safety object answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Dedupe in a Durable Object per scope (`DedupeLedger`, which the Worker
 * re-exports and binds). Pick the scope so one key always lands in one object:
 * the consumer and the org (`<app>:<org>`). Rejects on a slow or failed answer
 * (default 1 s); `processOnce` then does not run the work, and the delivery retries.
 */
export function durableObjectDedupeStore(namespace: ObjectNamespace, scope: string, opts: { timeoutMs?: number } = {}): DedupeStore {
  const timeoutMs = opts.timeoutMs ?? 1000;
  return {
    async begin(key, leaseMs) {
      const r = (await callObject(namespace, scope, "begin", { key, ms: leaseMs }, timeoutMs)) as { state?: unknown };
      if (r.state === "started" || r.state === "busy" || r.state === "done") return r.state;
      throw new Error("dedupe ledger answered something else");
    },
    async complete(key, keepMs) {
      await callObject(namespace, scope, "complete", { key, ms: keepMs }, timeoutMs);
    },
    async abandon(key) {
      await callObject(namespace, scope, "abandon", { key }, timeoutMs);
    },
  };
}

/** The storage a Durable Object gives its class (`DurableObjectStorage` fits it). */
export interface LedgerStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T = unknown>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options: { prefix: string; limit: number }): Promise<Map<string, T>>;
}

const MAX_DEDUPE_KEY = 512;
const MAX_DEDUPE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The Durable Object behind `durableObjectDedupeStore`. Rows live in the
 * object's storage, so they survive eviction and deploys (a dedupe table that
 * forgets is a duplicate waiting to happen). Lapsed rows read as absent and
 * are swept a few at a time. Plain class, no `cloudflare:workers` import, so
 * this module still loads in Node; without storage (tests) it keeps rows in memory.
 */
export class DedupeLedger {
  private readonly memory = new DedupeTable();
  private readonly storage: LedgerStorage | undefined;
  private ops = 0;

  constructor(state?: { storage?: LedgerStorage }, _env?: unknown) {
    this.storage = state?.storage;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const op = new URL(request.url).pathname.slice(1);
    let body: { key?: unknown; ms?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    const key = typeof body?.key === "string" && body.key.length > 0 && body.key.length <= MAX_DEDUPE_KEY ? body.key : null;
    const ms = Number.isInteger(body?.ms) && (body.ms as number) > 0 && (body.ms as number) <= MAX_DEDUPE_MS ? (body.ms as number) : null;
    if (!key) return Response.json({ error: "invalid key" }, { status: 400 });
    const now = Date.now();
    if (!this.storage) {
      if (op === "begin" && ms) return Response.json({ state: this.memory.begin(key, ms, now) });
      if (op === "complete" && ms) {
        this.memory.complete(key, ms, now);
        return Response.json({ ok: true });
      }
      if (op === "abandon") {
        this.memory.abandon(key);
        return Response.json({ ok: true });
      }
      return Response.json({ error: "invalid request" }, { status: 400 });
    }
    const k = `k:${key}`;
    if (op === "begin" && ms) {
      const row = await this.storage.get<{ done: boolean; until: number }>(k);
      if (row && row.until > now) return Response.json({ state: row.done ? "done" : "busy" });
      await this.storage.put(k, { done: false, until: now + ms });
      if (++this.ops % 64 === 0) await this.sweep(now);
      return Response.json({ state: "started" });
    }
    if (op === "complete" && ms) {
      await this.storage.put(k, { done: true, until: now + ms });
      return Response.json({ ok: true });
    }
    if (op === "abandon") {
      const row = await this.storage.get<{ done: boolean }>(k);
      if (row && !row.done) await this.storage.delete(k);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "invalid request" }, { status: 400 });
  }

  private async sweep(now: number): Promise<void> {
    const rows = await this.storage!.list<{ until: number }>({ prefix: "k:", limit: 256 });
    for (const [k, r] of rows) if (r.until <= now) await this.storage!.delete(k);
  }
}

/**
 * Run `work` once per key across redeliveries. Returns `{ ran: false }` when
 * the key is done or another delivery holds it (answer the bus 2xx for `done`;
 * for `busy`, a retry later is right). A throw abandons the key and rethrows,
 * so the delivery retries. The key is normally the event id, or `idempotencykey`
 * when the trigger has one.
 */
export async function processOnce<T>(
  store: DedupeStore,
  key: string,
  work: () => Promise<T>,
  opts: { leaseMs?: number; keepMs?: number } = {},
): Promise<{ ran: true; value: T } | { ran: false; state: "busy" | "done" }> {
  const state = await store.begin(key, opts.leaseMs ?? DEFAULT_LEASE_MS);
  if (state !== "started") return { ran: false, state };
  let value: T;
  try {
    value = await work();
  } catch (err) {
    await store.abandon(key).catch(() => {});
    throw err;
  }
  await store.complete(key, opts.keepMs ?? DEFAULT_KEEP_MS);
  return { ran: true, value };
}

/** The dedupe key of a delivered event: its idempotency key when it has one, else org and id. */
export function deliveryKey(e: Pick<EventEnvelope, "orgid" | "id" | "idempotencykey">): string {
  return e.idempotencykey ? `idem:${e.orgid}:${e.idempotencykey}` : `id:${e.orgid}:${e.id}`;
}

// ---- debounce: per-subject coalescing ---------------------------------------

export interface CoalesceOptions<T> {
  /** Quiet time after the latest event before the batch fires. */
  windowMs: number;
  /** Longest a key's first event waits, however busy the key stays. */
  maxWaitMs: number;
  /** How a new value joins the pending one. Default: the newest wins. */
  merge?: (pending: T, next: T) => T;
  /** Pending keys kept; at the limit, the one due soonest fires early. Default 10,000. */
  maxKeys?: number;
}

export interface Flush<T> {
  key: string;
  value: T;
  /** Events coalesced into this one. */
  count: number;
  firstAt: number;
  lastAt: number;
}

type Pending<T> = { value: T; count: number; firstAt: number; lastAt: number };

/**
 * Per-subject debounce. A key's batch fires at `lastAt + windowMs` or
 * `firstAt + maxWaitMs`, whichever comes first, so a burst of any length on
 * one subject costs at most one reaction per `maxWaitMs`, and a quiet subject
 * reacts `windowMs` after its last event. Pure: the caller owns the clock and
 * the timer (`nextDueAt`), and can persist `toJSON()` in a Durable Object.
 */
export class Coalescer<T> {
  private readonly pending = new Map<string, Pending<T>>();
  private readonly maxKeys: number;

  constructor(private readonly opts: CoalesceOptions<T>) {
    if (!(opts.windowMs > 0) || !(opts.maxWaitMs >= opts.windowMs)) throw new Error("need windowMs > 0 and maxWaitMs >= windowMs");
    this.maxKeys = opts.maxKeys ?? 10_000;
  }

  /** Add one event. Returns a batch only when the key limit forced the soonest-due key to fire early. */
  offer(key: string, value: T, now: number): Flush<T> | undefined {
    const p = this.pending.get(key);
    if (p) {
      p.value = this.opts.merge ? this.opts.merge(p.value, value) : value;
      p.count++;
      p.lastAt = now;
      return undefined;
    }
    let evicted: Flush<T> | undefined;
    if (this.pending.size >= this.maxKeys) {
      let soonest: string | undefined;
      let at = Infinity;
      for (const [k, q] of this.pending) {
        const due = this.dueAt(q);
        if (due < at) {
          at = due;
          soonest = k;
        }
      }
      if (soonest !== undefined) evicted = this.take(soonest);
    }
    this.pending.set(key, { value, count: 1, firstAt: now, lastAt: now });
    return evicted;
  }

  /** Batches due at `now`, removed from the pending set. */
  due(now: number): Flush<T>[] {
    const out: Flush<T>[] = [];
    for (const [k, p] of this.pending) if (this.dueAt(p) <= now) out.push(this.take(k));
    return out;
  }

  /** When the next batch is due; undefined when nothing is pending. */
  nextDueAt(): number | undefined {
    let at: number | undefined;
    for (const p of this.pending.values()) {
      const d = this.dueAt(p);
      if (at === undefined || d < at) at = d;
    }
    return at;
  }

  get size(): number {
    return this.pending.size;
  }

  toJSON(): [string, Pending<T>][] {
    return [...this.pending];
  }

  static from<T>(opts: CoalesceOptions<T>, saved: [string, Pending<T>][] | undefined): Coalescer<T> {
    const c = new Coalescer(opts);
    for (const [k, p] of saved ?? []) c.pending.set(k, { ...p });
    return c;
  }

  private dueAt(p: Pending<T>): number {
    return Math.min(p.lastAt + this.opts.windowMs, p.firstAt + this.opts.maxWaitMs);
  }

  private take(key: string): Flush<T> {
    const p = this.pending.get(key)!;
    this.pending.delete(key);
    return { key, ...p };
  }
}

/**
 * A `Coalescer` with its own timer, for a long-lived process. `onFlush`
 * receives each batch once; a throw is the caller's to handle (it is not
 * retried here: put the retry in the work, or use a durable runtime).
 */
export function debouncer<T>(opts: CoalesceOptions<T> & { onFlush: (batch: Flush<T>) => void | Promise<void>; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const c = new Coalescer<T>(opts);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerAt: number | undefined;
  const fire = () => {
    timer = undefined;
    timerAt = undefined;
    for (const b of c.due(now())) void opts.onFlush(b);
    arm();
  };
  const arm = () => {
    const at = c.nextDueAt();
    if (at === undefined || (timerAt !== undefined && timerAt <= at)) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(fire, Math.max(0, at - now()));
  };
  return {
    offer(key: string, value: T) {
      const early = c.offer(key, value, now());
      if (early) void opts.onFlush(early);
      arm();
    },
    /** Fire everything pending now (shutdown). */
    flushAll() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      timerAt = undefined;
      for (const b of c.due(Infinity)) void opts.onFlush(b);
    },
    get pending() {
      return c.size;
    },
  };
}

// ---- fan-in barrier -----------------------------------------------------------

export interface FanInResult<T> {
  id: string;
  reason: "complete" | "timeout";
  /** What arrived, by member key. */
  values: Record<string, T>;
  /** Named members that never arrived (timeout with `members`); otherwise empty. */
  missing: string[];
  expected: number;
}

type Barrier<T> = { expected: number; members?: Set<string>; values: Map<string, T>; deadline: number };

/**
 * Wait for N related events, or a timeout, then fire exactly once. Arrivals
 * are keyed by member (an event id, a child's id), so a redelivered arrival is
 * not counted twice, and anything after the barrier fired is ignored. With
 * `members`, only those keys count and a timeout names the missing ones.
 * Fired barriers are remembered (bounded) so a late arrival cannot reopen one.
 */
export class FanInBarrier<T> {
  private readonly open_ = new Map<string, Barrier<T>>();
  private readonly fired = new Set<string>();

  constructor(private readonly opts: { maxFired?: number } = {}) {}

  /** Open a barrier. False when it is open or already fired. */
  open(id: string, spec: { expect?: number; members?: readonly string[]; timeoutMs: number }, now: number): boolean {
    if (this.open_.has(id) || this.fired.has(id)) return false;
    const members = spec.members ? new Set(spec.members) : undefined;
    const expected = members ? members.size : spec.expect ?? 0;
    if (!Number.isInteger(expected) || expected < 1) throw new Error("a barrier expects at least one member");
    this.open_.set(id, { expected, ...(members ? { members } : {}), values: new Map(), deadline: now + spec.timeoutMs });
    return true;
  }

  /** Record one arrival. Returns the result when this arrival completes the barrier. */
  arrive(id: string, member: string, value: T, now: number): FanInResult<T> | null {
    const b = this.open_.get(id);
    if (!b || now >= b.deadline) return null;
    if (b.members && !b.members.has(member)) return null;
    if (b.values.has(member)) return null;
    b.values.set(member, value);
    if (b.values.size < b.expected) return null;
    return this.fire(id, b, "complete");
  }

  /** Barriers whose deadline passed, fired with what they have. */
  expired(now: number): FanInResult<T>[] {
    const out: FanInResult<T>[] = [];
    for (const [id, b] of this.open_) if (now >= b.deadline) out.push(this.fire(id, b, "timeout"));
    return out;
  }

  get pending(): number {
    return this.open_.size;
  }

  private fire(id: string, b: Barrier<T>, reason: FanInResult<T>["reason"]): FanInResult<T> {
    this.open_.delete(id);
    this.fired.add(id);
    const max = this.opts.maxFired ?? 100_000;
    while (this.fired.size > max) this.fired.delete(this.fired.values().next().value!);
    const missing = b.members ? [...b.members].filter((m) => !b.values.has(m)).sort() : [];
    return { id, reason, values: Object.fromEntries(b.values), missing, expected: b.expected };
  }
}

// ---- budgets: per pair and per org -------------------------------------------

/** One class: reactions. `principal` caps one pair (from, to); `org` caps the whole org. */
export type ReactionClass = "react";

/**
 * Per hour: 20 reactions from one principal to another, 600 in an org
 * (the agent layer's R6 and R7). Per-org caps come from configuration
 * (`parseOrgOverrides` from `@admetos/sdk/ratelimit`).
 */
export const DEFAULT_REACTION_BUDGET: LimitPolicy<ReactionClass> = {
  windowSeconds: 3600,
  defaults: { react: { principal: 20, org: 600 } },
  orgs: {},
};

export type ReactionDecision = { ok: true } | { ok: false; limit: "pair" | "org" | "unavailable"; retryAfterSeconds: number };

function keyPart(v: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(v) ? v : `h${stableHash(v)}`;
}

/**
 * Budgets on the RateLimiter port (ADR 0023): a reaction from `from` to `to`
 * in `org` is counted under its pair and its org together, or under neither.
 * Fails closed by default: a loop guard that lets everything through while its
 * counters are down is a storm with extra steps.
 */
export function reactionBudget(limiter: RateLimiter, policy: LimitPolicy<ReactionClass> = DEFAULT_REACTION_BUDGET, opts: { onError?: "closed" | "open" } = {}) {
  return {
    async admit(r: { org: string; from: string; to: string }): Promise<ReactionDecision> {
      const tier = tierFor(policy, "react", r.org);
      const org = keyPart(r.org);
      const pairKey = `safety:react:org:${org}:pair:${keyPart(r.from)}>${keyPart(r.to)}`;
      let d: RateDecision;
      try {
        d = await limiter.take(`org:${r.org}`, [
          { key: pairKey, max: tier.principal, windowSeconds: policy.windowSeconds },
          { key: `safety:react:org:${org}`, max: tier.org, windowSeconds: policy.windowSeconds },
        ]);
      } catch {
        return opts.onError === "open" ? { ok: true } : { ok: false, limit: "unavailable", retryAfterSeconds: 5 };
      }
      if (d.ok) return { ok: true };
      return { ok: false, limit: d.key === pairKey ? "pair" : "org", retryAfterSeconds: d.retryAfterSeconds };
    },
  };
}

// ---- anti-flap: threshold monitors with a dead band ---------------------------

export type Comparison = "at_least" | "at_most" | "equals";

/**
 * How far a value must travel back before a true condition goes false:
 * ten per cent of the threshold, never less than one whole unit (Operate's
 * rule: around a count of 3, ten per cent is no band at all).
 */
export function deadBand(threshold: number): number {
  if (!Number.isFinite(threshold)) return 1;
  return Math.max(1, Math.abs(threshold) * 0.1);
}

/**
 * Whether a condition holds, given whether it held before. Entering uses the
 * threshold; leaving needs the value past the threshold by the dead band, so
 * a value sitting on the threshold does not flap. `equals` has no band ("about
 * 5" is a different claim than "5"). A value or threshold that is not a finite
 * number never holds.
 */
export function conditionHolds(compare: Comparison, threshold: number, value: number, wasTrue: boolean): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(threshold)) return false;
  const band = wasTrue ? deadBand(threshold) : 0;
  switch (compare) {
    case "at_least":
      return value >= threshold - band;
    case "at_most":
      return value <= threshold + band;
    case "equals":
      return value === threshold;
  }
}

/**
 * A monitor that reports news, not state: `observe` answers `entered` or
 * `left` only on a transition, so a condition that stays true emits once,
 * and the dead band keeps a value oscillating on the threshold from emitting
 * at all after it first enters.
 */
export class FlapGuard {
  private readonly held = new Map<string, boolean>();

  constructor(private readonly compare: Comparison, private readonly threshold: number) {}

  observe(key: string, value: number): "entered" | "left" | null {
    const was = this.held.get(key) ?? false;
    const now = conditionHolds(this.compare, this.threshold, value, was);
    if (now === was) return null;
    this.held.set(key, now);
    return now ? "entered" : "left";
  }

  holds(key: string): boolean {
    return this.held.get(key) ?? false;
  }
}

// ---- loop breaker: repeated triggers and runaway volume ------------------------

export interface LoopLimits {
  /** Identical triggers allowed inside `windowMs`; the next one trips. At most `MAX_LOOP_LIMIT`. */
  maxRepeats: number;
  windowMs: number;
  /** Triggers allowed in any hour; the next one trips. At most `MAX_LOOP_LIMIT`. */
  maxPerHour: number;
}

/** The agent layer's R12: a third identical trigger in ten minutes, or a 31st in an hour, trips. */
export const DEFAULT_LOOP_LIMITS: LoopLimits = { maxRepeats: 2, windowMs: 10 * 60_000, maxPerHour: 30 };

export interface LoopState {
  /** Recent triggers, newest last, bounded. */
  recent: Array<{ at: number; fingerprint: string }>;
}

export type LoopVerdict = { ok: true; state: LoopState } | { ok: false; state: LoopState; reason: "repeated" | "runaway"; count: number };

/** How many recent triggers the state keeps. */
export const MAX_LOOP_KEPT = 200;
/**
 * The highest limit the breaker can count to with `MAX_LOOP_KEPT` triggers
 * kept. A larger limit, or one that is not a finite number, is read as this, so
 * a limit set too high still trips rather than never.
 */
export const MAX_LOOP_LIMIT = MAX_LOOP_KEPT - 1;

const loopLimit = (n: number): number => (Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 0), MAX_LOOP_LIMIT) : MAX_LOOP_LIMIT);

/** A stable fingerprint of what a trigger asks for (the event id differs per firing; this does not). */
export function triggerFingerprint(e: Pick<EventEnvelope, "type" | "subject" | "actortype" | "actorid">): string {
  return stableHash(`${e.type}\u0000${e.subject ?? ""}\u0000${e.actortype}\u0000${e.actorid}`);
}

/**
 * Everest's loop guard. Pass every background trigger of one agent through
 * it before a run starts; persist `state` per agent. A trip means: do not run,
 * pause the agent, tell its owner once. Pure.
 */
export function checkLoop(previous: LoopState | undefined, fingerprint: string, now: number, limits: LoopLimits = DEFAULT_LOOP_LIMITS): LoopVerdict {
  const horizon = now - Math.max(limits.windowMs, 3_600_000);
  const recent = (previous?.recent ?? []).filter((r) => r.at > horizon);
  const repeats = recent.filter((r) => r.fingerprint === fingerprint && r.at > now - limits.windowMs).length + 1;
  const lastHour = recent.filter((r) => r.at > now - 3_600_000).length + 1;
  const state: LoopState = { recent: [...recent, { at: now, fingerprint }].slice(-MAX_LOOP_KEPT) };
  if (repeats > loopLimit(limits.maxRepeats)) return { ok: false, state, reason: "repeated", count: repeats };
  if (lastHour > loopLimit(limits.maxPerHour)) return { ok: false, state, reason: "runaway", count: lastHour };
  return { ok: true, state };
}

// ---- per-subject order on the consumer -------------------------------------------

type Seq = Pick<EventEnvelope, "subject" | "subjectseq">;

/**
 * Release a subject's events in `subjectseq` order, which the bus assigns at
 * publish (webhooks may arrive out of order; retries reorder them). An event
 * ahead of a gap is held until the gap fills or `gapTimeoutMs` passes; an
 * event at or behind what was released is a duplicate and dropped. The first
 * event seen for a subject sets its start. Events without a subject or a
 * sequence pass straight through.
 */
export class SubjectSequencer<E extends Seq> {
  private readonly next = new Map<string, number>();
  private readonly held = new Map<string, Map<number, { e: E; at: number }>>();

  constructor(private readonly opts: { gapTimeoutMs: number; maxSubjects?: number }) {}

  offer(e: E, now: number): E[] {
    if (!e.subject || e.subjectseq === undefined) return [e];
    const key = e.subject;
    const expected = this.next.get(key);
    if (expected === undefined) {
      this.remember(key, e.subjectseq + 1);
      return [e, ...this.release(key)];
    }
    if (e.subjectseq < expected) return [];
    if (e.subjectseq > expected) {
      let h = this.held.get(key);
      if (!h) this.held.set(key, (h = new Map()));
      if (!h.has(e.subjectseq)) h.set(e.subjectseq, { e, at: now });
      return [];
    }
    this.remember(key, expected + 1);
    return [e, ...this.release(key)];
  }

  /** Held events whose gap has waited `gapTimeoutMs`: the gap is skipped and they go in order. */
  expired(now: number): E[] {
    const out: E[] = [];
    for (const [key, h] of [...this.held]) {
      const oldest = Math.min(...[...h.values()].map((x) => x.at));
      if (now - oldest < this.opts.gapTimeoutMs) continue;
      const first = Math.min(...h.keys());
      this.remember(key, first);
      out.push(...this.release(key));
    }
    return out;
  }

  get heldCount(): number {
    let n = 0;
    for (const h of this.held.values()) n += h.size;
    return n;
  }

  private release(key: string): E[] {
    const out: E[] = [];
    const h = this.held.get(key);
    let n = this.next.get(key)!;
    while (h?.has(n)) {
      out.push(h.get(n)!.e);
      h.delete(n);
      n++;
    }
    if (h && !h.size) this.held.delete(key);
    this.next.set(key, n);
    return out;
  }

  private remember(key: string, n: number): void {
    this.next.delete(key);
    this.next.set(key, n);
    const max = this.opts.maxSubjects ?? 100_000;
    while (this.next.size > max) {
      const oldest = this.next.keys().next().value!;
      if (this.held.has(oldest)) break;
      this.next.delete(oldest);
    }
  }
}
