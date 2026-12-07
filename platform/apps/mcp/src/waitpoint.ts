import type { ApprovalObligation, PolicyRequest } from "@admetos/contracts";

/**
 * The approval waitpoint's storage (ADR 0026): one held call per handle, its
 * exact arguments (canonical JSON, already hashed and capped by the gateway)
 * and what became of it. Runs at most once: `claim` moves a held call to
 * `running` for exactly one caller, and nothing moves it back except a
 * `release` when the call provably never left the gateway.
 *
 * One port, two adapters: `memoryWaitpoints` for tests and local runs, and
 * `durableObjectWaitpoints` (one `HeldCallStore` object per handle) in the
 * Worker, where the single-threaded object is what makes `claim` atomic.
 */

export type HeldStatus = "held" | "running" | "ran" | "failed" | "ended";

export interface HeldCall {
  handle: string;
  orgId: string;
  /** The verified caller that asked: only the same principal may follow or run it. */
  principal: { kind: "person" | "agent"; sub: string; id: string };
  app: string;
  tool: string;
  /** The arguments' canonical JSON: exactly what runs. */
  arguments: string;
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
  /** Why it ended without running: denied, expired, refused (the re-check), or unavailable (Govern never took it). */
  reason?: string;
  /** The tool's result, kept when it fits; `resultKept: false` when it did not. */
  result?: unknown;
  resultKept?: boolean;
  resultHash?: string;
}

export interface Waitpoints {
  /** Store a new held call. False if the handle is taken. */
  put(call: HeldCall): Promise<boolean>;
  get(handle: string): Promise<HeldCall | undefined>;
  /** `held` to `running`, once, before `expiresAt`. The call to run, or undefined when someone else has it or it may not run. */
  claim(handle: string, now: number): Promise<HeldCall | undefined>;
  /** `running` back to `held`: the call never reached the app (no token, app unreachable before the request). */
  release(handle: string): Promise<void>;
  /** The end of it. A held or running call only; an ended one stays as it ended. */
  finish(handle: string, end: { status: "ran" | "failed" | "ended"; reason?: string; result?: unknown; resultKept?: boolean; resultHash?: string }): Promise<HeldCall | undefined>;
}

/** How long a held call's record is kept after it lapses, so a late poll still learns what happened. */
export const HELD_CALL_RECORD_DAYS = 7;

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

const KEY = "call";

/** The rules for one handle, over whatever storage holds it. */
async function op(storage: Storage, body: { op: string; call?: HeldCall; now?: number; end?: Parameters<Waitpoints["finish"]>[1] }): Promise<unknown> {
  const call = await storage.get<HeldCall>(KEY);
  switch (body.op) {
    case "put":
      if (call || !body.call) return false;
      await storage.put(KEY, body.call);
      return true;
    case "get":
      return call ?? null;
    case "claim": {
      if (!call || call.status !== "held" || (body.now ?? Date.now()) >= Date.parse(call.expiresAt)) return null;
      const next = { ...call, status: "running" as const, runningSince: body.now ?? Date.now() };
      await storage.put(KEY, next);
      return next;
    }
    case "release":
      if (call?.status === "running") await storage.put(KEY, { ...call, status: "held", runningSince: undefined });
      return null;
    case "finish": {
      if (!call || !body.end || (call.status !== "held" && call.status !== "running")) return call ?? null;
      const next: HeldCall = { ...call, ...body.end, runningSince: undefined };
      await storage.put(KEY, next);
      return next;
    }
    default:
      throw new Error(`unknown op ${body.op}`);
  }
}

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
  const run = (handle: string, body: Parameters<typeof op>[1]) => {
    const next = queue.then(() => op(storage(handle), body));
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    calls,
    put: async (call) => (await run(call.handle, { op: "put", call })) as boolean,
    get: async (handle) => ((await run(handle, { op: "get" })) as HeldCall | null) ?? undefined,
    claim: async (handle, now) => ((await run(handle, { op: "claim", now })) as HeldCall | null) ?? undefined,
    release: async (handle) => void (await run(handle, { op: "release" })),
    finish: async (handle, end) => ((await run(handle, { op: "finish", end })) as HeldCall | null) ?? undefined,
  };
}

/** The Durable Object holding one held call. Fetch-only, like the rate limit counter. */
export class HeldCallStore {
  constructor(
    private readonly state: { storage: Storage & { setAlarm(at: number): Promise<void>; deleteAll(): Promise<void> } },
    _env?: unknown,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: { op?: unknown; call?: HeldCall; now?: number; end?: Parameters<Waitpoints["finish"]>[1] };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    if (typeof body.op !== "string") return Response.json({ error: "no op" }, { status: 400 });
    const out = await op(this.state.storage, { ...body, op: body.op });
    // The record outlives the approval long enough for a late poll, then goes.
    if (body.op === "put" && out === true && body.call) await this.state.storage.setAlarm(Date.parse(body.call.expiresAt) + HELD_CALL_RECORD_DAYS * 86_400_000);
    return Response.json({ out });
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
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
    release: async (h) => void (await call(h, { op: "release" })),
    finish: async (h, end) => (await call<HeldCall | null>(h, { op: "finish", end })) ?? undefined,
  };
}
