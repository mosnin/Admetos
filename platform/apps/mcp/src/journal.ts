import { JOURNAL_ID_PATTERN, type BuiltToolCall, type PolicyAction } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { compensatedEvent, httpCallEvents, type CallEvents } from "./bus.js";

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
  /** Forbid compensation across installations. Old records require manual reconciliation. */
  installationBinding?: string;
  /** Same originating grant and delegation when the original principal follows this entry. */
  authorityBinding?: string;
  /** Policy facts for authorizing a person acting on an agent's entry, including a closed entry. */
  readAction?: PolicyAction;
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
  observe?: { call: BuiltToolCall; fields: { at: string; hash: string; required: boolean }[]; precondition?: "etag" };
  status: JournalStatus;
  /** When `compensating` began, ms since the epoch. */
  compensatingSince?: number;
  /** Keep claim identities distinct even when retries share a clock tick. */
  lastClaim?: number;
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
  /** How many times the journal's alarm has tried to send the pending event. */
  eventAttempts?: number;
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
  claim(id: string, now: number, approval?: string): Promise<JournalEntry | undefined>;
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
      const now = body.now ?? Date.now();
      if (!entry || !("call" in entry.compensation) || !(now < Date.parse(entry.expiresAt)) ||
          entry.status !== (body.approval === undefined ? "recorded" : "held") || entry.approval !== body.approval) return null;
      const since = Math.max(now, (entry.lastClaim ?? -1) + 1);
      const next: JournalEntry = { ...entry, status: "compensating", compensatingSince: since, lastClaim: since };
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
      // A terminal journal record retains the inverse name for its event
      // and status. It can never be claimed again. Erase both call inputs.
      delete next.observe;
      if ("call" in next.compensation) {
        next.compensation = { call: { tool: next.compensation.call.tool, arguments: {} } };
      }
      await storage.put(KEY, next);
      return { entry: next, finished: true };
    }
    case "published":
      if (entry?.eventPending) {
        const next: JournalEntry = { ...entry };
        delete next.eventPending;
        delete next.eventAttempts;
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
    claim: async (id, now, approval) => ((await run(id, { op: "claim", now, approval })) as JournalEntry | null) ?? undefined,
    release: async (id, since) => void (await run(id, { op: "release", since })),
    finish: async (id, since, end) => finished((await run(id, { op: "finish", since, end })) as Wire),
    published: async (id) => void (await run(id, { op: "published" })),
  };
}

/** The Durable Object holding one journal entry. Fetch-only, like `HeldCallStore`. */
/**
 * Retrying a pending `call.compensated` (ADR 0032 decision 7): the first try
 * is the gateway's, as the inverse ends; when that fails the entry's own alarm
 * tries again after 30 s, doubling to at most an hour, up to
 * `EVENT_MAX_ATTEMPTS` tries (about four and a half hours), and never past
 * the entry's expiry. Then it gives up, logs it, and the entry still says the
 * event is pending, so an undo of it tries once more.
 */
export const EVENT_RETRY_FIRST_MS = 30_000;
export const EVENT_RETRY_MAX_MS = 60 * 60_000;
export const EVENT_MAX_ATTEMPTS = 10;

export function eventRetryDelay(attempts: number): number {
  return Math.min(EVENT_RETRY_FIRST_MS * 2 ** Math.max(0, attempts), EVENT_RETRY_MAX_MS);
}

type AlarmStorage = Storage & { setAlarm(at: number): Promise<void>; deleteAll(): Promise<void> };

/** What the Worker's environment gives the journal for sending its own events; the gateway's first-party client. */
export interface JournalEnv {
  ISSUER?: string;
  MCP_CLIENT_ID?: string;
  MCP_CLIENT_SECRET?: string;
  EVENTS_URL?: string;
}

export interface JournalAlarmDeps {
  /** Unset: no bus is configured, so nothing is retried and the alarm only deletes the entry when it expires. */
  events?: CallEvents;
  now: () => number;
  log?: (entry: Record<string, unknown>) => void;
}

/** One alarm: send a pending event, or schedule the next try, or delete the entry once it has expired. */
export async function journalAlarm(storage: AlarmStorage, deps: JournalAlarmDeps): Promise<void> {
  const entry = await storage.get<JournalEntry>(KEY);
  if (!entry) return void (await storage.deleteAll());
  const now = deps.now();
  const expires = Date.parse(entry.expiresAt);
  if (now >= expires) return void (await storage.deleteAll());
  const attempts = entry.eventAttempts ?? 0;
  const event = deps.events ? compensatedEvent(entry, now) : undefined;
  if (!deps.events || !event || attempts >= EVENT_MAX_ATTEMPTS) return void (await storage.setAlarm(expires));
  try {
    await deps.events.publish(entry.orgId, event);
    const next: JournalEntry = { ...entry };
    delete next.eventPending;
    delete next.eventAttempts;
    await storage.put(KEY, next);
    deps.log?.({ event: "mcp.event_published", org: entry.orgId, type: event.type, entry: entry.id, attempts: attempts + 1, by: "alarm" });
    await storage.setAlarm(expires);
  } catch (err) {
    const tried = attempts + 1;
    await storage.put(KEY, { ...entry, eventAttempts: tried });
    const gaveUp = tried >= EVENT_MAX_ATTEMPTS;
    deps.log?.({ event: gaveUp ? "mcp.event_abandoned" : "mcp.event_unpublished", org: entry.orgId, type: event.type, entry: entry.id, attempts: tried, reason: err instanceof Error ? err.message.slice(0, 200) : "unknown" });
    await storage.setAlarm(gaveUp ? expires : Math.min(now + eventRetryDelay(tried), expires));
  }
}

export class JournalEntryStore {
  private readonly deps: JournalAlarmDeps;

  constructor(
    private readonly state: { storage: AlarmStorage },
    env?: JournalEnv,
    /** For tests: the bus and the clock. A Worker passes neither. */
    deps?: Partial<JournalAlarmDeps>,
  ) {
    const configured = env?.ISSUER && env.MCP_CLIENT_ID && env.MCP_CLIENT_SECRET && env.EVENTS_URL;
    const events =
      deps?.events ??
      (configured ? httpCallEvents({ issuer: env.ISSUER!, clientId: env.MCP_CLIENT_ID!, clientSecret: env.MCP_CLIENT_SECRET!, eventsUrl: env.EVENTS_URL!, fetch: (i, init) => fetch(i, init) }) : undefined);
    this.deps = {
      now: deps?.now ?? Date.now,
      ...(events ? { events } : {}),
      log: deps?.log ?? ((entry) => createLogger("mcp").info("journal", entry)),
    };
  }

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
    // An inverse ended with its event to send: the alarm backs the gateway's own try up (ADR 0032 decision 7).
    if (body.op === "finish" && this.deps.events) {
      const done = out as Wire;
      if (done.finished && done.entry?.eventPending) await this.state.storage.setAlarm(Math.min(this.deps.now() + EVENT_RETRY_FIRST_MS, Date.parse(done.entry.expiresAt)));
    }
    return Response.json({ out });
  }

  async alarm(): Promise<void> {
    await journalAlarm(this.state.storage, this.deps);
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
    claim: async (id, now, approval) => (await call<JournalEntry | null>(id, { op: "claim", now, approval })) ?? undefined,
    release: async (id, since) => void (await call(id, { op: "release", since })),
    finish: async (id, since, end) => finished(await call<Wire>(id, { op: "finish", since, end })),
    published: async (id) => void (await call(id, { op: "published" })),
  };
}
