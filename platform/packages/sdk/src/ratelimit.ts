/**
 * Rate limits behind one port (ADR 0023). A `RateLimiter` decides several
 * limits together: either every one has room and each is counted, or none is
 * counted and the answer says how long to wait. Two adapters:
 *
 * - `memoryLimiter()`: one process's counters, for tests and local runs.
 * - `durableObjectLimiter(namespace)`: Cloudflare, with the counters of one
 *   scope in one Durable Object (`RateLimitCounter`, re-exported by the
 *   Worker), so every isolate in every location shares them and a scope's
 *   limits are decided atomically.
 *
 * Each limit is a token bucket (GCRA): `max` requests at once, refilled at
 * `max` per `windowSeconds`. One deadline per key, no window edge to time.
 *
 * The shape of a limit is Accounts' (`apps/accounts/src/limits.ts`):
 * `{ key, max, windowSeconds }`, keys naming what they count and never a
 * secret: `<service>:<what>:<who>:<value>`.
 *
 * Whether a caller fails open or closed when the limiter itself fails is the
 * caller's decision, per limit: `take` rejects, it never guesses.
 */

import { CounterIndex, earlier, type Clock } from "./counter-index.js";

export interface Limit {
  key: string;
  max: number;
  windowSeconds: number;
}

export type RateDecision = { ok: true } | { ok: false; key: string; retryAfterSeconds: number };

export interface RateLimiter {
  /**
   * Count one request under every limit in `limits`, or none of them.
   * `scope` groups limits decided together (an org, an address); an adapter
   * may keep one scope's counters in one place, another may ignore it, so a
   * key must name everything it counts on its own. Rejects when the limiter
   * cannot answer.
   */
  take(scope: string, limits: readonly Limit[]): Promise<RateDecision>;
}

const MAX_LIMITS = 8;
const MAX_KEY = 256;

function validLimit(l: unknown): l is Limit {
  if (!l || typeof l !== "object") return false;
  const { key, max, windowSeconds } = l as Record<string, unknown>;
  return (
    typeof key === "string" &&
    key.length > 0 &&
    key.length <= MAX_KEY &&
    Number.isInteger(max) &&
    (max as number) >= 1 &&
    (max as number) <= 1_000_000 &&
    Number.isInteger(windowSeconds) &&
    (windowSeconds as number) >= 1 &&
    (windowSeconds as number) <= 86_400
  );
}

/** One to eight valid rules. A repeated name must describe the same rule. */
export function validLimits(limits: unknown): limits is Limit[] {
  if (!Array.isArray(limits) || limits.length < 1 || limits.length > MAX_LIMITS) return false;
  for (let i = 0; i < limits.length; i++) {
    const rule = limits[i];
    if (!validLimit(rule)) return false;
    for (let j = 0; j < i; j++) {
      const prior = limits[j] as Limit;
      if (prior.key === rule.key && (prior.max !== rule.max || prior.windowSeconds !== rule.windowSeconds))
        return false;
    }
  }
  return true;
}

function millis(now: number): number {
  // Leave room for differences between clocks and one full window.
  if (!Number.isFinite(now) || Math.abs(now) > 2 ** 52 - 86_400_000) throw new RangeError("invalid counter time");
  return Math.floor(now);
}

/** Add one interval to max(now, old deadline) without adding a fraction to a large epoch. */
function arrive(prior: Clock | undefined, now: number, window: number, rate: number): Clock {
  const active = prior && prior.ready > now ? prior : undefined;
  // Rebase an outstanding fraction conservatively if a policy changes.
  const spare = !active ? 0 : active.rate === rate ? active.spare : Math.floor((active.spare * rate) / active.rate);
  const due = window - spare;
  const step = Math.ceil(due / rate);
  return { ready: (active?.ready ?? now) + step, spare: step * rate - due, rate };
}

/**
 * In-memory token buckets (GCRA) shared by both adapters. A request must
 * fit every named bucket and the table. A busy key is never evicted to
 * make room. If space binds, the first cold key names the refusal. Inputs
 * use milliseconds, rounded down. Retry delays assume no intervening calls.
 */
export class TokenBuckets {
  private readonly tat = new CounterIndex();

  constructor(private readonly maxKeys = 50_000) {
    if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw new RangeError("invalid counter capacity");
  }

  take(limits: readonly Limit[], now: number): RateDecision {
    if (!validLimits(limits)) throw new Error("invalid limits");
    now = millis(now);
    const next = new Map<string, Clock>();
    let firstCold: string | undefined;
    let added = 0,
      key = "";
    let until: Clock = { ready: now, spare: 0, rate: 1 };
    for (const rule of limits) {
      if (next.has(rule.key)) continue;
      const prior = this.tat.get(rule.key);
      if (!prior || prior.ready <= now) firstCold ??= rule.key;
      if (!prior) added++;
      const window = rule.windowSeconds * 1000;
      const clock = arrive(prior, now, window, rule.max);
      next.set(rule.key, clock);
      const fits = { ready: clock.ready - window, spare: clock.spare, rate: clock.rate };
      if (earlier(until, fits)) {
        until = fits;
        key = rule.key;
      }
    }
    if (next.size > this.maxKeys) throw new RangeError("limits exceed counter capacity");
    const needed = this.tat.size + added - this.maxKeys;
    const reuse = needed > 0 ? this.tat.firstOutside(next, needed) : undefined;
    if (reuse && earlier(until, reuse[needed - 1]!)) {
      until = reuse[needed - 1]!;
      key = firstCold!;
    }
    if (until.ready > now) return { ok: false, key, retryAfterSeconds: Math.ceil((until.ready - now) / 1000) };

    // Commit only after the whole decision. A normal take never has to
    // scan a table of unrelated keys, even if every deadline is equal.
    if (reuse) for (const entry of reuse) this.tat.forget(entry);
    for (const [name, clock] of next) this.tat.advance(name, clock);
    if (reuse) this.tat.expire(now, MAX_LIMITS - needed);
    return { ok: true };
  }

  /** Explicit maintenance may clear all idle keys. Live keys always keep their place. */
  sweep(now: number): void {
    this.tat.expire(millis(now));
  }

  get size(): number {
    return this.tat.size;
  }
}

/** One process's counters. For tests and local runs; in a Worker each isolate would count alone. */
export function memoryLimiter(opts: { now?: () => number; maxKeys?: number } = {}): RateLimiter {
  const buckets = new TokenBuckets(opts.maxKeys);
  const now = opts.now ?? Date.now;
  return {
    async take(_scope, limits) {
      return buckets.take(limits, now());
    },
  };
}

/** The part of a Durable Object namespace binding this module uses (`DurableObjectNamespace` fits it). */
export interface CounterNamespace {
  idFromName(name: string): unknown;
  get(id: never): { fetch(input: string, init?: RequestInit): Promise<Response> };
}

/**
 * Counters in a Durable Object per scope (`RateLimitCounter`). One call per
 * request, with a deadline (default 1 s): a slow or failed answer rejects and
 * the caller applies its fail-open or fail-closed rule.
 */
export function durableObjectLimiter(namespace: CounterNamespace, opts: { timeoutMs?: number } = {}): RateLimiter {
  const timeoutMs = opts.timeoutMs ?? 1000;
  return {
    async take(scope, limits) {
      if (!validLimits(limits)) throw new Error("invalid limits");
      const stub = namespace.get(namespace.idFromName(scope) as never);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("rate limiter timed out")), timeoutMs);
      });
      try {
        const res = await Promise.race([
          stub.fetch("https://ratelimit.invalid/take", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ limits }) }),
          deadline,
        ]);
        if (!res.ok) throw new Error(`rate limiter answered ${res.status}`);
        const d = (await res.json()) as Partial<{ ok: boolean; key: string; retryAfterSeconds: number }>;
        if (d.ok === true) return { ok: true };
        if (d.ok === false && typeof d.key === "string" && Number.isInteger(d.retryAfterSeconds) && d.retryAfterSeconds! >= 1) {
          return { ok: false, key: d.key, retryAfterSeconds: d.retryAfterSeconds! };
        }
        throw new Error("rate limiter answered something else");
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
  };
}

/**
 * The Durable Object behind `durableObjectLimiter`. A Worker re-exports it
 * (`export { RateLimitCounter } from "@admetos/sdk/ratelimit"`) and binds it.
 * The counters live in the object's memory: requests to one object are
 * serialized, so a scope's limits are decided atomically. An object that sits
 * idle long enough to be evicted forgets its counts, which only happens when
 * nobody is calling. Plain class, no `cloudflare:workers` import, so this
 * module still loads in Node.
 */
export class RateLimitCounter {
  private readonly buckets = new TokenBuckets();

  constructor(_state?: unknown, _env?: unknown) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    const limits = (body as { limits?: unknown } | null)?.limits;
    if (!validLimits(limits)) return Response.json({ error: "invalid limits" }, { status: 400 });
    return Response.json(this.buckets.take(limits, Date.now()));
  }
}

// ---- addresses -------------------------------------------------------------

/**
 * The bucket an address counts in: an IPv4 address as is, an IPv6 address by
 * its /64, the smallest block one subscriber is normally given (counting per
 * address would hand one caller 2^64 buckets).
 */
export function addressBucket(ip: string): string {
  const v = ip.trim().toLowerCase();
  if (!v.includes(":")) return v || "unknown";
  // An IPv4 address written as IPv6 is that IPv4 address.
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(v);
  if (mapped) return mapped[1]!;
  const [head = "", tail] = v.split("::", 2);
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // An embedded IPv4 tail fills the last two groups; it never reaches the /64.
  const missing = Math.max(0, 8 - left.length - right.length);
  const groups = tail === undefined ? left : [...left, ...Array<string>(missing).fill("0"), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => (g || "0").replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

// ---- per-org policy -------------------------------------------------------

/** A class of request's two caps per window: one caller (a person, an agent, an app) and its whole org. */
export interface Tier {
  principal: number;
  org: number;
}

export interface LimitPolicy<C extends string> {
  windowSeconds: number;
  defaults: Record<C, Tier>;
  /** Per org id, the caps that differ from the defaults. Config, not code. */
  orgs: Record<string, Partial<Record<C, Partial<Tier>>>>;
}

/** The caps for `cls` in `orgId`: the defaults, with that org's overrides on top. */
export function tierFor<C extends string>(policy: LimitPolicy<C>, cls: C, orgId: string): Tier {
  const base = policy.defaults[cls];
  const over = Object.hasOwn(policy.orgs, orgId) ? policy.orgs[orgId]?.[cls] : undefined;
  return { principal: over?.principal ?? base.principal, org: over?.org ?? base.org };
}

const cap = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1_000_000;

/**
 * Per-org overrides from configuration (a Worker var holding JSON):
 * `{"<org id>": {"<class>": {"principal": 300, "org": 2000}}}`. Unknown
 * classes and fields are ignored; anything malformed is an error, so the
 * caller can log it and keep the defaults rather than run on a half-read
 * config.
 */
export function parseOrgOverrides<C extends string>(raw: string | undefined, classes: readonly C[]): LimitPolicy<C>["orgs"] {
  if (!raw || !raw.trim()) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("rate limit overrides must be an object of org ids");
  const out: LimitPolicy<C>["orgs"] = {};
  for (const [orgId, perClass] of Object.entries(parsed)) {
    if (!perClass || typeof perClass !== "object" || Array.isArray(perClass)) throw new Error(`rate limit overrides for ${orgId} must be an object`);
    const o: Partial<Record<C, Partial<Tier>>> = {};
    for (const cls of classes) {
      const t = (perClass as Record<string, unknown>)[cls];
      if (t === undefined) continue;
      if (!t || typeof t !== "object") throw new Error(`rate limit override ${orgId}.${cls} must be an object`);
      const { principal, org } = t as Record<string, unknown>;
      if (principal !== undefined && !cap(principal)) throw new Error(`rate limit override ${orgId}.${cls}.principal must be a positive integer`);
      if (org !== undefined && !cap(org)) throw new Error(`rate limit override ${orgId}.${cls}.org must be a positive integer`);
      o[cls] = { ...(principal !== undefined ? { principal } : {}), ...(org !== undefined ? { org } : {}) };
    }
    out[orgId] = o;
  }
  return out;
}

// ---- the refusal every product answers (ADR 0062) ----------------------------

/** The stable code of a refused request, in every product's body: `{error: "rate_limited", retryAfter}`. */
export const RATE_LIMITED = "rate_limited";

/** The JSON-RPC error code of a refused MCP request (ADR 0023 decision 8), in the implementation-defined server range. */
export const RATE_LIMITED_RPC_CODE = -32029;

/**
 * The largest request body each route class reads, in bytes (ADR 0062). A
 * route reads at most this many bytes whatever Content-Length says, and
 * answers 413 past it. Uploads have their own, explicit caps.
 */
export const BODY_CAPS = {
  /** OAuth registration, token, revocation and device routes: a few form fields or a small JSON object. */
  oauth: 16 * 1024,
  /** JSON APIs and MCP requests. */
  api: 1024 * 1024,
  /** Signed webhooks from a provider or the bus. */
  webhook: 1024 * 1024,
} as const;

/** Whole seconds to wait, at least 1, for a wait in milliseconds. */
export function retryAfterFromMs(waitMs: number): number {
  return Math.max(1, Math.ceil((Number.isFinite(waitMs) ? waitMs : 1000) / 1000));
}

/**
 * The 429 a product answers when a limit refuses a request (ADR 0062):
 * `Retry-After` in whole seconds and the same wait in the body. A JSON-RPC
 * request (`rpc`) gets a JSON-RPC error with code -32029 and the wait in
 * `data`; anything else gets `{error: "rate_limited", retryAfter}`.
 */
export function rateLimitedResponse(
  retryAfterSeconds: number,
  opts: { rpc?: { id: string | number | null }; headers?: Record<string, string> } = {},
): Response {
  const wait = Math.max(1, Math.ceil(retryAfterSeconds));
  const headers = { "content-type": "application/json", "cache-control": "no-store", "retry-after": String(wait), ...opts.headers };
  const body = opts.rpc
    ? { jsonrpc: "2.0", id: opts.rpc.id, error: { code: RATE_LIMITED_RPC_CODE, message: "Too many requests", data: { error: RATE_LIMITED, retryAfter: wait } } }
    : { error: RATE_LIMITED, retryAfter: wait };
  return new Response(JSON.stringify(body), { status: 429, headers });
}

/**
 * Which refusals to audit (ADR 0062): a key refused `threshold` times within
 * `windowMs` is "tripped", reported once, then again at most once a window
 * while it keeps being refused. Memory only, per process: it decides when to
 * write an audit line, never whether a request is served, so a second
 * instance writing its own line is harmless.
 */
export class TripTracker {
  private readonly seen = new Map<string, { count: number; since: number; reportedAt?: number }>();

  constructor(
    private readonly threshold = 3,
    private readonly windowMs = 10 * 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  /** Note one refusal of `key`; true when this refusal should write the audit event. */
  refused(key: string, now: number): boolean {
    let s = this.seen.get(key);
    if (!s || now - s.since > this.windowMs) {
      if (!s && this.seen.size >= this.maxKeys) this.seen.delete(this.seen.keys().next().value!);
      s = { count: 0, since: now, ...(s?.reportedAt !== undefined ? { reportedAt: s.reportedAt } : {}) };
      this.seen.set(key, s);
    }
    s.count += 1;
    if (s.count < this.threshold) return false;
    if (s.reportedAt !== undefined && now - s.reportedAt < this.windowMs) return false;
    s.reportedAt = now;
    return true;
  }
}
