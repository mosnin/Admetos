import { JOURNAL_ID_PATTERN, type BuiltToolCall } from "@admetos/contracts";

/**
 * The action journal (ADR 0032, decision 3): one entry per call the gateway
 * let through whose tool declares how it is taken back, written when the
 * call answers, with the compensating call already built from the call's
 * arguments and result. `admetos_undo` reads it.
 *
 * An entry runs its compensation at most once: `claim` moves it from
 * `recorded` to `compensating` for exactly one caller, `release` moves it back
 * only when the inverse provably never left the gateway, and `finish` ends it
 * only from the run its caller claimed. An entry that says `manual` is never
 * claimed: undo refuses it with its reason.
 *
 * One port, two adapters, as for held calls (waitpoint.ts): `memoryJournal`
 * for tests and local runs, `durableObjectJournal` (one `JournalEntryStore`
 * object per entry, deleted 30 days after the call) in the Worker.
 */

export type JournalStatus = "recorded" | "held" | "compensating" | "compensated" | "failed";

/** Why a call cannot be taken back by the gateway: a person must. */
export type ManualReason = "declared_manual" | "not_served" | "unresolved" | "too_large" | "unchecked";

export interface JournalEntry {
  /** `jrn_` and 26 base32 characters. */
  id: string;
  orgId: string;
  /**
   * The verified caller that made the call. It may undo it; so may an org
   * owner or admin, or the agent's owner, for an agent's call (the floor's
   * `undoForAnother`). The inverse runs as whoever undoes it.
   */
  principal: { kind: "person" | "agent"; sub: string; id: string };
  app: string;
  tool: string;
  traceId: string;
  receiptId?: string;
  at: string;
  expiresAt: string;
  /** The built inverse, or why there is none. */
  compensation: { call: BuiltToolCall } | { manual: ManualReason; pointer?: string };
  /**
   * How the record is read back before the inverse runs (ADR 0032 decision
   * 5): the observing call, and each field the call wrote with the SHA-256 of
   * its canonical JSON as the call left it. Hashes, never values. Absent when
   * the tool declares no `observe`.
   */
  observe?: { call: BuiltToolCall; fields: { at: string; hash: string; required: boolean }[] };
  status: JournalStatus;
  /** When `compensating` began, ms since the epoch. */
  compensatingSince?: number;
  /** The held approval the inverse waits behind, when policy asked for one. */
  approval?: string;
  /** How the compensation ended: the app's error, `indeterminate`, `interrupted`. */
  reason?: string;
  /** The receipt of the decision that let the inverse through. */
  compensationReceiptId?: string;
  /** Who ran the inverse, when it ran: the caller, or an owner, admin or the agent's owner. */
  undoneBy?: { kind: "person" | "agent"; id: string };
  /** The inverse ran and its `call.compensated` event has not reached the bus yet. */
  eventPending?: boolean;
}

/** Entries are kept this long after the call (ADR 0032). */
export const JOURNAL_RETENTION_DAYS = 30;
/** The most a built inverse may weigh; a larger one is recorded as `manual` (ADR 0032, decision 3). */
export const MAX_JOURNAL_CALL_BYTES = 16 * 1024;
export const JOURNAL_ID = JOURNAL_ID_PATTERN;

export type JournalEnd = { status: "compensated" | "failed"; reason?: string; compensationReceiptId?: string; undoneBy?: { kind: "person" | "agent"; id: string }; eventPending?: boolean };

export interface Journal {
  /** Store a new entry. False if the id is taken. */
  put(entry: JournalEntry): Promise<boolean>;
  get(id: string): Promise<JournalEntry | undefined>;
  /** `recorded` to `held`, naming the approval the inverse waits behind. Undefined when it is not `recorded`. */
  hold(id: string, approval: string): Promise<JournalEntry | undefined>;
  /** `recorded` (or `held`) to `compensating`, once. The entry to run, or undefined when someone else has it or there is nothing to run. */
  claim(id: string, now: number): Promise<JournalEntry | undefined>;
  /** `compensating` back to `recorded`: the inverse never reached the app. */
  release(id: string, since: number): Promise<void>;
  /** End the run its caller claimed (the same `compensatingSince`). Otherwise nothing changes and `finished` is false. */
  finish(id: string, since: number, end: JournalEnd): Promise<{ entry: JournalEntry | undefined; finished: boolean }>;
  /** The entry's `call.compensated` event reached the bus. */
  published(id: string): Promise<void>;
}

interface Storage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

const KEY = "entry";

interface OpBody {
  op: string;
  entry?: JournalEntry;
  now?: number;
  since?: number;
  approval?: string;
  end?: JournalEnd;
}

async function op(storage: Storage, body: OpBody): Promise<unknown> {
  const entry = await storage.get<JournalEntry>(KEY);
  switch (body.op) {
    case "put":
      if (entry || !body.entry) return false;
      await storage.put(KEY, body.entry);
      return true;
    case "get":
      return entry ?? null;
    case "hold": {
      if (!entry || entry.status !== "recorded" || !body.approval) return null;
      const next: JournalEntry = { ...entry, status: "held", approval: body.approval };
      await storage.put(KEY, next);
      return next;
    }
    case "claim": {
      if (!entry || !("call" in entry.compensation) || (entry.status !== "recorded" && entry.status !== "held")) return null;
      const next: JournalEntry = { ...entry, status: "compensating", compensatingSince: body.now ?? Date.now() };
      await storage.put(KEY, next);
      return next;
    }
    case "release":
      if (entry?.status === "compensating" && entry.compensatingSince === body.since) {
        const next: JournalEntry = { ...entry, status: entry.approval ? "held" : "recorded" };
        delete next.compensatingSince;
        await storage.put(KEY, next);
      }
      return null;
    case "finish": {
      if (!entry || !body.end || entry.status !== "compensating" || entry.compensatingSince !== body.since) return { entry: entry ?? null, finished: false };
      const next: JournalEntry = { ...entry, ...body.end };
      delete next.compensatingSince;
      await storage.put(KEY, next);
      return { entry: next, finished: true };
    }
    case "published":
      if (entry?.eventPending) {
        const next: JournalEntry = { ...entry };
        delete next.eventPending;
        await storage.put(KEY, next);
      }
      return null;
    default:
      throw new Error(`unknown op ${body.op}`);
  }
}

type Wire = { entry: JournalEntry | null; finished: boolean };
const finished = (w: Wire) => ({ entry: w.entry ?? undefined, finished: w.finished === true });

export function memoryJournal(): Journal & { entries: Map<string, JournalEntry> } {
  const entries = new Map<string, JournalEntry>();
  const storage = (id: string): Storage => ({
    async get<T>() {
      const e = entries.get(id);
      return (e ? structuredClone(e) : undefined) as T | undefined;
    },
    async put(_key, value) {
      entries.set(id, structuredClone(value as JournalEntry));
    },
  });
  // One operation at a time, as a Durable Object's input gate gives the Worker.
  let queue: Promise<unknown> = Promise.resolve();
  const run = (id: string, body: OpBody) => {
    const next = queue.then(() => op(storage(id), body));
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    entries,
    put: async (entry) => (await run(entry.id, { op: "put", entry })) as boolean,
    get: async (id) => ((await run(id, { op: "get" })) as JournalEntry | null) ?? undefined,
    hold: async (id, approval) => ((await run(id, { op: "hold", approval })) as JournalEntry | null) ?? undefined,
    claim: async (id, now) => ((await run(id, { op: "claim", now })) as JournalEntry | null) ?? undefined,
    release: async (id, since) => void (await run(id, { op: "release", since })),
    finish: async (id, since, end) => finished((await run(id, { op: "finish", since, end })) as Wire),
    published: async (id) => void (await run(id, { op: "published" })),
  };
}

/** The Durable Object holding one journal entry. Fetch-only, like `HeldCallStore`. */
export class JournalEntryStore {
  constructor(
    private readonly state: { storage: Storage & { setAlarm(at: number): Promise<void>; deleteAll(): Promise<void> } },
    _env?: unknown,
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: Omit<OpBody, "op"> & { op?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    if (typeof body.op !== "string") return Response.json({ error: "no op" }, { status: 400 });
    const out = await op(this.state.storage, { ...body, op: body.op });
    if (body.op === "put" && out === true && body.entry) await this.state.storage.setAlarm(Date.parse(body.entry.expiresAt));
    return Response.json({ out });
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}

type Namespace = { idFromName(name: string): unknown; get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> } };

export function durableObjectJournal(namespace: Namespace, opts: { timeoutMs?: number } = {}): Journal {
  const timeoutMs = opts.timeoutMs ?? 2000;
  async function call<T>(id: string, body: Record<string, unknown>): Promise<T> {
    const stub = namespace.get(namespace.idFromName(id) as never);
    const res = await stub.fetch("https://journal.invalid/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`journal answered ${res.status}`);
    return ((await res.json()) as { out: T }).out;
  }
  return {
    put: (e) => call<boolean>(e.id, { op: "put", entry: e }),
    get: async (id) => (await call<JournalEntry | null>(id, { op: "get" })) ?? undefined,
    hold: async (id, approval) => (await call<JournalEntry | null>(id, { op: "hold", approval })) ?? undefined,
    claim: async (id, now) => (await call<JournalEntry | null>(id, { op: "claim", now })) ?? undefined,
    release: async (id, since) => void (await call(id, { op: "release", since })),
    finish: async (id, since, end) => finished(await call<Wire>(id, { op: "finish", since, end })),
    published: async (id) => void (await call(id, { op: "published" })),
  };
}
