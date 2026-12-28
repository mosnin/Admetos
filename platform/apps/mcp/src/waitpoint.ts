import type { ApprovalObligation, ApprovalOutcome, PolicyRequest } from "@admetos/contracts";

/**
 * The approval waitpoint's storage (ADR 0026): one held call per handle, its
 * exact arguments (canonical JSON, already hashed and capped by the gateway)
 * and what became of it. Runs at most once: `claim` moves a held call to
 * `running` for exactly one caller, and nothing moves it back except a
 * `release` when the call provably never left the gateway. `finish` ends a
 * call only from the state its caller read: a refusal from `held`, a run (or
 * the follower that gives up on it) from the `running` it saw, so a caller
 * that lost a race changes nothing and reports nothing
 * (specs/tla/HeldCall.tla, FINISH_CAS).
 *
 * One port, two adapters: `memoryWaitpoints` for tests and local runs, and
 * `durableObjectWaitpoints` (one `HeldCallStore` object per handle) in the
 * Worker, where the single-threaded object is what makes `claim` atomic.
 */

export type HeldStatus = "held" | "running" | "ran" | "failed" | "ended";

export interface HeldCall {
  handle: string;
  orgId: string;
  /** Older records without this precondition cannot authorize a new run or release a result. */
  catalogBinding?: string;
  descriptorHash?: string;
  membershipVersion?: number;
  /** The verified caller that asked: only the same principal may follow or run it. */
  principal: { kind: "person" | "agent"; sub: string; id: string };
  app: string;
  tool: string;
  /** Record receipt binding computed before the operation key is discarded. */
  recordBinding?: string;
  /** Canonical JSON while runnable. Empty after a terminal transition. */
  arguments: string;
  /** Original caller's deduplication key. No other caller metadata is forwarded. */
  idempotencyKey?: string;
  argumentsHash: string;
  /** The policy request as it was asked (no arguments in it), for the re-check. */
  request: PolicyRequest;
  obligations: ApprovalObligation[];
  receipt: { id: string; at: string };
  traceId: string;
  createdAt: string;
  expiresAt: string;
  status: HeldStatus;
  /** When `running` began, ms since the epoch. */
  runningSince?: number;
  lastClaim?: number;
  /** Why it ended without running: denied, expired, refused (the re-check), or unavailable (Govern never took it). */
  reason?: string;
  /** The tool's result, kept when it fits; `resultKept: false` when it did not. */
  result?: unknown;
  resultKept?: boolean;
  resultHash?: string;
  /** Saved with the terminal transition until Govern confirms the outcome. */
  pendingReport?: PendingReport;
}

export interface PendingReport {
  message: ApprovalOutcome;
  attempt: number;
  retryAt: number;
}

/** One immutable message per terminal call. Recovery takes a lease after backoff. */
export function scheduleReport(message: ApprovalOutcome, now: number, attempt = 1): PendingReport {
  const delay = Math.min(900_000, 30_000 * 2 ** Math.min(5, attempt - 1));
  return { message, attempt, retryAt: now + delay };
}

/** The state a caller read before ending a call: `finish` applies only while it still holds. */
export type FinishFrom = { status: "held" } | { status: "running"; runningSince?: number };

export type FinishEnd = { status: "ran" | "failed" | "ended"; reason?: string; result?: unknown; resultKept?: boolean; resultHash?: string; pendingReport?: PendingReport };

/** The call as it stands after `finish`, and whether this caller's finish is what ended it. */
export interface Finished {
  call: HeldCall | undefined;
  finished: boolean;
}

export interface Waitpoints {
  /** Store a new held call. False if the handle is taken. */
  put(call: HeldCall): Promise<boolean>;
  get(handle: string): Promise<HeldCall | undefined>;
  /** `held` to `running`, once, before `expiresAt`. The call to run, or undefined when someone else has it or it may not run. */
  claim(handle: string, now: number): Promise<HeldCall | undefined>;
  /** `running` back to `held`: the call never reached the app (no token, app unreachable before the request). */
  release(handle: string, since: number): Promise<boolean>;
  /**
   * The end of it, only while the call is still in the state `from` names (for
   * `running`, the same run: its `runningSince`). Otherwise nothing changes and
   * `finished` is false: someone else ended, ran or reclaimed it first.
   */
  finish(handle: string, from: FinishFrom, end: FinishEnd): Promise<Finished>;
  /** Resume only the pending outcome report. Neither method can reopen the call. */
  claimReport(handle: string, now: number): Promise<PendingReport | undefined>;
  acknowledgeReport(handle: string, attempt: number): Promise<void>;
}

/** How long a held call's record is kept after it lapses, so a late poll still learns what happened. */
export const HELD_CALL_RECORD_DAYS = 7;

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

const KEY = "call";

/** The rules for one handle, over whatever storage holds it. */
interface OpBody {
  op: string;
  call?: HeldCall;
  now?: number;
  attempt?: number;
  since?: number;
  from?: FinishFrom;
  end?: FinishEnd;
}

/** Whether the call is still in the state its caller read. */
function stillAt(call: HeldCall, from: FinishFrom): boolean {
  if (call.status !== from.status) return false;
  return from.status === "held" || call.runningSince === from.runningSince;
}

async function op(storage: Storage, body: OpBody): Promise<unknown> {
  const call = await storage.get<HeldCall>(KEY);
  switch (body.op) {
    case "put":
      if (call || !body.call) return false;
      await storage.put(KEY, body.call);
      return true;
    case "get":
      return call ?? null;
    case "claim": {
      const now = body.now ?? Date.now();
      if (!call || call.status !== "held" || !(now < Date.parse(call.expiresAt))) return null;
      const since = Math.max(now, (call.lastClaim ?? -1) + 1);
      const next = { ...call, status: "running" as const, runningSince: since, lastClaim: since };
      await storage.put(KEY, next);
      return next;
    }
    case "release":
      if (call?.status !== "running" || body.since === undefined || call.runningSince !== body.since) return false;
      await storage.put(KEY, { ...call, status: "held", runningSince: undefined });
      return true;
    case "finish": {
      if (!call || !body.end || !body.from || !stillAt(call, body.from)) return { call: call ?? null, finished: false };
      // Only a running owner can send these fields. A follow-up uses
      // result metadata, the original request digest and the report.
      const next: HeldCall = { ...call, ...body.end, arguments: "", runningSince: undefined };
      delete next.idempotencyKey;
      await storage.put(KEY, next);
      return { call: next, finished: true };
    }
    case "claimReport": {
      const report = call?.pendingReport;
      if (!call || !report || call.status === "held" || call.status === "running" ||
          body.now === undefined || !Number.isSafeInteger(body.now) || body.now < report.retryAt) return null;
      const next = scheduleReport(report.message, body.now, report.attempt + 1);
      await storage.put(KEY, { ...call, pendingReport: next });
      return next;
    }
    case "acknowledgeReport": {
      if (call?.pendingReport && call.pendingReport.attempt === body.attempt) {
        const { pendingReport: _done, ...next } = call;
        await storage.put(KEY, next);
      }
      return null;
    }
    default:
      throw new Error(`unknown op ${body.op}`);
  }
}

type Wire = { call: HeldCall | null; finished: boolean };
const finished = (w: Wire): Finished => ({ call: w.call ?? undefined, finished: w.finished === true });

export function memoryWaitpoints(): Waitpoints & { calls: Map<string, HeldCall> } {
  const calls = new Map<string, HeldCall>();
  const storage = (handle: string): Storage => ({
    async get<T>() {
      const c = calls.get(handle);
      return (c ? structuredClone(c) : undefined) as T | undefined;
    },
    async put(_key, value) {
      calls.set(handle, structuredClone(value as HeldCall));
    },
  });
  // One operation at a time, as a Durable Object's input gate gives the Worker: a claim reads and writes as one step.
  let queue: Promise<unknown> = Promise.resolve();
  const run = (handle: string, body: OpBody) => {
    const next = queue.then(() => op(storage(handle), body));
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    calls,
    put: async (call) => (await run(call.handle, { op: "put", call })) as boolean,
    get: async (handle) => ((await run(handle, { op: "get" })) as HeldCall | null) ?? undefined,
    claim: async (handle, now) => ((await run(handle, { op: "claim", now })) as HeldCall | null) ?? undefined,
    release: async (handle, since) => (await run(handle, { op: "release", since })) === true,
    finish: async (handle, from, end) => finished((await run(handle, { op: "finish", from, end })) as Wire),
    claimReport: async (handle, now) => ((await run(handle, { op: "claimReport", now })) as PendingReport | null) ?? undefined,
    acknowledgeReport: async (handle, attempt) => void (await run(handle, { op: "acknowledgeReport", attempt })),
  };
}

/** Includes the first inline send. Explicit resumes can continue after this limit. */
export const REPORT_ATTEMPT_LIMIT = 10;

export interface AlarmTransaction extends Storage {
  setAlarm(at: number): Promise<void>;
  delete(key: string): Promise<boolean>;
}

interface WaitpointState {
  storage: Storage & { transaction<T>(fn: (txn: AlarmTransaction) => Promise<T>): Promise<T> };
}

interface Recovery {
  now?: () => number;
  // A reporter has no path back into tool dispatch or into the caller's session.
  report?: (orgId: string, handle: string, message: ApprovalOutcome, signal: AbortSignal) => Promise<void>;
  log?: (entry: Record<string, unknown>) => void;
}

function forgetAt(call: HeldCall): number {
  return Date.parse(call.expiresAt) + HELD_CALL_RECORD_DAYS * 86_400_000;
}

/**
 * One object per handle. Commit the first lease and alarm together with
 * the terminal outcome. The storage transaction never makes a network
 * request. On a crash the next lease is already scheduled. A late response
 * can clear only its own attempt. The original deletion deadline never moves.
 */
export class HeldCallStore {
  constructor(private readonly state: WaitpointState, private readonly recovery: Recovery = {}) {}

  private due(call: HeldCall) {
    const pending = call.pendingReport;
    return this.recovery.report && pending && pending.attempt < REPORT_ATTEMPT_LIMIT &&
      call.status !== "held" && call.status !== "running"
      ? Math.min(forgetAt(call), pending.retryAt)
      : forgetAt(call);
  }

  private async apply(tx: AlarmTransaction, body: OpBody): Promise<unknown> {
    return op({
      get: <T>(key: string) => tx.get<T>(key),
      put: async (key, value) => {
        await tx.put(key, value);
        // Claiming or releasing a tool call never changes its retention.
        if (body.op !== "claim" && body.op !== "release") await tx.setAlarm(this.due(value as HeldCall));
      },
    }, body);
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: Omit<OpBody, "op"> & { op?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    if (!body || typeof body.op !== "string") return Response.json({ error: "no op" }, { status: 400 });
    const input = { ...body, op: body.op };
    const out = body.op === "get" ? await op(this.state.storage, input)
      : await this.state.storage.transaction(tx => this.apply(tx, input));
    return Response.json({ out });
  }

  async alarm(): Promise<void> {
    const { report, log } = this.recovery;
    const now = (this.recovery.now ?? Date.now)();
    const lease = await this.state.storage.transaction(async tx => {
      const call = await tx.get<HeldCall>(KEY);
      if (!call) return;
      if (!(now < forgetAt(call))) {
        await tx.delete(KEY);
        return;
      }
      // Alarms can be delivered twice, or after an explicit lease or ack.
      if (!report || now < this.due(call)) {
        await tx.setAlarm(this.due(call));
        return;
      }
      const pending = await this.apply(tx, { op: "claimReport", now }) as PendingReport | null;
      if (!pending) {
        await tx.setAlarm(forgetAt(call));
        return;
      }
      return { orgId: call.orgId, handle: call.handle, ...pending };
    });
    if (!lease || !report) return;
    const { orgId, handle, message, attempt } = lease;
    const base = { org: orgId, handle, attempt, outcome: message.outcome, by: "alarm" };
    try {
      await report(orgId, handle, message, AbortSignal.timeout(3000));
    } catch {
      log?.({ event: "mcp.approvals_unavailable", ...base, op: "report", limitReached: attempt >= REPORT_ATTEMPT_LIMIT });
      return;
    }
    await this.state.storage.transaction(tx => this.apply(tx, { op: "acknowledgeReport", attempt }));
    log?.({ event: "mcp.approval_report_recovered", ...base });
  }
}

type Namespace = { idFromName(name: string): unknown; get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> } };

export function durableObjectWaitpoints(namespace: Namespace, opts: { timeoutMs?: number } = {}): Waitpoints {
  const timeoutMs = opts.timeoutMs ?? 2000;
  async function call<T>(handle: string, body: Record<string, unknown>): Promise<T> {
    const stub = namespace.get(namespace.idFromName(handle) as never);
    const res = await stub.fetch("https://waitpoint.invalid/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`waitpoint answered ${res.status}`);
    return ((await res.json()) as { out: T }).out;
  }
  return {
    put: (c) => call<boolean>(c.handle, { op: "put", call: c }),
    get: async (h) => (await call<HeldCall | null>(h, { op: "get" })) ?? undefined,
    claim: async (h, now) => (await call<HeldCall | null>(h, { op: "claim", now })) ?? undefined,
    release: async (h, since) => (await call<boolean>(h, { op: "release", since })) === true,
    finish: async (h, from, end) => finished(await call<Wire>(h, { op: "finish", from, end })),
    claimReport: async (h, now) => (await call<PendingReport | null>(h, { op: "claimReport", now })) ?? undefined,
    acknowledgeReport: async (h, attempt) => void (await call(h, { op: "acknowledgeReport", attempt })),
  };
}
