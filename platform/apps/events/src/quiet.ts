import { QUIET_TYPE, QuietWatch, quietNoticeId, type QuietNotice } from "@admetos/contracts";
import type { QueueMessage } from "./app.js";
import { disableAppSubscriptions, disableUngranted, grantCovers, type InstallationDirectory } from "./installations.js";
import { announce } from "./failures.js";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("events");

/**
 * Quiet watches (ADR 0039): silence as a bus event. A subscription that
 * declares `quiet` has one timer. Creating the subscription arms it, and so
 * does every event the subscription matches (fan-out). When a window passes
 * with nothing matching, the timer publishes one `com.admetos.events.subscription.quiet`
 * into the org and waits for the next match before it arms again.
 *
 * The timer remembers the latest match it has seen and only ever moves it
 * forward, so a fan-out that runs twice, or out of order, arms nothing new.
 * The notice's id comes from the window, so a timer that fires twice
 * publishes once. In the Worker each timer is a Durable Object with an alarm
 * (`QuietTimer`); tests use `memoryQuietTimers`.
 */

/** One arm: the subscription's latest match (or creation) at `at`, in ms, under a window of `afterSeconds`. */
export interface QuietArm {
  orgid: string;
  subscriptionId: string;
  afterSeconds: number;
  at: number;
}

export interface QuietTimers {
  arm(a: QuietArm): Promise<void>;
  disarm(orgid: string, subscriptionId: string): Promise<void>;
}

/** What one timer holds. `firedFor` is the `lastMatchAt` whose window has already been published. */
export interface QuietState {
  orgid: string;
  subscriptionId: string;
  afterSeconds: number;
  lastMatchAt: number;
  firedFor: number | null;
}

/** The state after an arm, or null when the arm changes nothing (a repeat, or a match older than one already seen). */
export function armed(prev: QuietState | undefined, a: QuietArm): QuietState | null {
  if (prev && prev.orgid === a.orgid && prev.afterSeconds === a.afterSeconds && a.at <= prev.lastMatchAt) return null;
  const lastMatchAt = prev && prev.orgid === a.orgid ? Math.max(prev.lastMatchAt, a.at) : a.at;
  return { orgid: a.orgid, subscriptionId: a.subscriptionId, afterSeconds: a.afterSeconds, lastMatchAt, firedFor: prev?.orgid === a.orgid ? prev.firedFor : null };
}

/** When the timer's window ends, or null when that window was already published. */
export function dueAt(s: QuietState): number | null {
  return s.firedFor === s.lastMatchAt ? null : s.lastMatchAt + s.afterSeconds * 1000;
}

/** What a firing did: published (or found it already published), not yet due, or the subscription no longer watches. */
export type FireOutcome = { kind: "published" } | { kind: "early"; at: number } | { kind: "gone" };

/**
 * Publish the notice for a timer whose window has passed. The subscription is
 * read again first: one deleted, turned off or no longer declaring a watch
 * ends the timer instead. Through the outbox like the bus's other notices, so
 * it fans out to whoever subscribes to `com.admetos.events.subscription.quiet` and the
 * grant checks of every delivery apply. Throws when the store cannot be read
 * or written, so the alarm retries; the id makes the retry publish nothing new.
 */
export async function fireQuiet(db: D1Database, queue: Queue<QueueMessage>, s: QuietState, now: number, directory?: InstallationDirectory): Promise<FireOutcome> {
  const row = await db
    .prepare("SELECT app, filter, webhook_installation AS instance, quiet FROM subscriptions WHERE id = ? AND orgid = ? AND disabled_at IS NULL")
    .bind(s.subscriptionId, s.orgid)
    .first<{ app: string; filter: string; instance: string | null; quiet: string | null }>();
  const watch = row?.quiet ? QuietWatch.safeParse(JSON.parse(row.quiet)) : null;
  if (!row || !watch?.success) return { kind: "gone" };
  if (row.instance !== null) {
    if (!directory) throw new Error("Installation check unavailable");
    const grant = await directory.grant(s.orgid, row.app);
    if (!grant || !grantCovers(grant, row.filter, row.instance)) {
      if (grant) await disableUngranted(db, s.orgid, s.subscriptionId, now);
      else await disableAppSubscriptions(db, s.orgid, row.app, now, row.instance);
      return { kind: "gone" };
    }
  }
  const due = s.lastMatchAt + s.afterSeconds * 1000;
  if (now < due) return { kind: "early", at: due };
  const data: QuietNotice = {
    subscriptionId: s.subscriptionId,
    app: row.app,
    window: { from: new Date(s.lastMatchAt).toISOString(), to: new Date(due).toISOString(), afterSeconds: s.afterSeconds },
    match: watch.data.match,
  };
  await announce(db, queue, { orgid: s.orgid, type: QUIET_TYPE, subject: s.subscriptionId, data, id: quietNoticeId(s.subscriptionId, s.lastMatchAt) }, now);
  return { kind: "published" };
}

/**
 * Timers in one process, for tests and local runs. `fire(now)` runs every
 * timer whose window has passed, as the Durable Object alarms would.
 */
export function memoryQuietTimers(directory?: InstallationDirectory): QuietTimers & {
  states: Map<string, QuietState>;
  fire(db: D1Database, queue: Queue<QueueMessage>, now: number): Promise<number>;
} {
  const states = new Map<string, QuietState>();
  const key = (orgid: string, id: string) => `${orgid}/${id}`;
  return {
    states,
    async arm(a) {
      const next = armed(states.get(key(a.orgid, a.subscriptionId)), a);
      if (next) states.set(key(a.orgid, a.subscriptionId), next);
    },
    async disarm(orgid, id) {
      states.delete(key(orgid, id));
    },
    async fire(db, queue, now) {
      let published = 0;
      for (const [k, s] of [...states]) {
        const due = dueAt(s);
        if (due === null || due > now) continue;
        const out = await fireQuiet(db, queue, s, now, directory);
        if (out.kind === "gone") states.delete(k);
        else if (out.kind === "published") {
          states.set(k, { ...s, firedFor: s.lastMatchAt });
          published++;
        }
      }
      return published;
    },
  };
}

type TimerStorage = {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
};

type TimerOp = { op: "arm"; arm: QuietArm } | { op: "disarm" };

/**
 * One subscription's timer: a Durable Object named `<org>/<subscription>`
 * holding a `QuietState` and at most one alarm. Arming moves the alarm to the
 * end of the newest window; the alarm publishes and clears itself.
 */
export class QuietTimer {
  constructor(
    private readonly state: { storage: TimerStorage },
    private readonly env: { DB: D1Database; EVENTS_QUEUE: Queue<QueueMessage>; ACCOUNTS?: InstallationDirectory },
  ) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: TimerOp;
    try {
      body = (await request.json()) as TimerOp;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    const storage = this.state.storage;
    if (body.op === "disarm") {
      await storage.deleteAlarm();
      await storage.deleteAll();
      return Response.json({ ok: true });
    }
    if (body.op !== "arm" || !body.arm) return Response.json({ error: "unknown op" }, { status: 400 });
    const next = armed(await storage.get<QuietState>("state"), body.arm);
    if (next) {
      await storage.put("state", next);
      const due = dueAt(next);
      if (due !== null) await storage.setAlarm(due);
    }
    return Response.json({ ok: true });
  }

  async alarm(): Promise<void> {
    const storage = this.state.storage;
    const s = await storage.get<QuietState>("state");
    if (!s || dueAt(s) === null) return;
    const out = await fireQuiet(this.env.DB, this.env.EVENTS_QUEUE, s, Date.now(), this.env.ACCOUNTS);
    if (out.kind === "gone") await storage.deleteAll();
    else if (out.kind === "early") await storage.setAlarm(out.at);
    else {
      // An arm that landed while this alarm ran moved the window on: keep it, and its alarm.
      const now = await storage.get<QuietState>("state");
      if (now && now.lastMatchAt === s.lastMatchAt) await storage.put("state", { ...now, firedFor: s.lastMatchAt });
    }
  }
}

type Namespace = { idFromName(name: string): unknown; get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> } };

/** The Worker's timers: one `QuietTimer` per subscription. Rejects when the object cannot be reached, so the caller retries. */
export function durableObjectQuietTimers(namespace: Namespace, opts: { timeoutMs?: number } = {}): QuietTimers {
  const timeoutMs = opts.timeoutMs ?? 2000;
  async function call(orgid: string, subscriptionId: string, body: TimerOp): Promise<void> {
    const stub = namespace.get(namespace.idFromName(`${orgid}/${subscriptionId}`) as never);
    const res = await stub.fetch("https://quiet.invalid/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`quiet timer answered ${res.status}`);
  }
  return {
    arm: (a) => call(a.orgid, a.subscriptionId, { op: "arm", arm: a }),
    disarm: (orgid, id) => call(orgid, id, { op: "disarm" }),
  };
}

/** Disarm without failing the caller: a timer left behind finds the subscription gone when it fires and ends itself. */
export async function disarmQuietly(timers: QuietTimers | undefined, orgid: string, subscriptionId: string): Promise<void> {
  if (!timers) return;
  try {
    await timers.disarm(orgid, subscriptionId);
  } catch (err) {
    log.warn("quiet timer disarm failed; it ends itself when it fires", { subscription: subscriptionId, ...errorFields(err) });
  }
}
