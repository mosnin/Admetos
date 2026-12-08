import { DeadLetter, EventEnvelope } from "@admetos/contracts";
import { recordingBus, type RecordedRequest, type RecordingBus } from "./bus.js";
import { parseTraceparent } from "./check.js";
import type { CheckResult, FakePlatform } from "./index.js";

/**
 * Delivery guarantees on a product's way to the bus (ADR 0060). The rules
 * drive the product's own outbox through a fake platform that goes down,
 * stays down, or refuses, and read what reached the bus, what the product
 * lists as dead letters, and what it logged. Nothing leaves the process.
 *
 * The product supplies `fresh()`, a new instance of its publisher on empty
 * storage, with four adapters over its real code:
 *
 * - `change(platform)` makes one change that publishes one event, through the
 *   real write path (the mutation, the route handler). Anything the write
 *   path runs after the commit in the same process (`after()`, a fire and
 *   forget promise, a scheduled action that is not a durable retry) may call
 *   `platform.fetch`; in the crash rule every such call throws, as if the
 *   process died at that moment, and its in-memory state is never used again.
 * - `recover(platform, now)` runs what a fresh process runs on its schedule:
 *   the cron drain, the scheduler sweep. `now` (ms) is the clock it must read.
 * - `deadLetters()` lists the product's dead letters (`DeadLetter`).
 * - `redrive(eventId, now)` puts one back, as an operator would.
 *
 * Each rule says what to fix. `DELIVERY_RULES` names them, for
 * `notApplicable` and for a product's own assertions.
 */

export const DELIVERY_RULES = [
  "delivery.change-survives-crash",
  "delivery.identity-stable",
  "delivery.backoff-respected",
  "delivery.attempts-bounded",
  "delivery.dead-letter-listed",
  "delivery.redrive-publishes",
  "delivery.refusal-not-retried",
  "delivery.calls-have-deadlines",
  "delivery.calls-traced",
  "delivery.calls-logged",
] as const;
export type DeliveryRule = (typeof DELIVERY_RULES)[number];

export interface PublisherUnderTest {
  change(platform: FakePlatform): Promise<void>;
  recover(platform: FakePlatform, now: number): Promise<void>;
  deadLetters(): Promise<unknown[]>;
  redrive(eventId: string, now: number): Promise<void>;
}

export interface DeliveryUnderTest {
  /** The app id: its namespace on the bus (`com.admetos.<app>.*`). */
  app: string;
  /** Accounts' origin the publisher mints its bus token from. Defaults to the mock issuer's. */
  issuer?: string;
  /** The bus origin the publisher is configured with. */
  eventsUrl?: string;
  /** A new publisher on empty storage, configured with the bus and issuer above. */
  fresh(): PublisherUnderTest | Promise<PublisherUnderTest>;
  /** The clock the scenarios start at (ms). Defaults to now. */
  now?: number;
  /** Rules that do not apply, each with the reason. */
  notApplicable?: Partial<Record<DeliveryRule, string>>;
}

/** How long the outage and refusal scenarios run the product's schedule: every three hours for four days. */
const OUTAGE_STEP_MS = 3 * 60 * 60_000;
const OUTAGE_STEPS = 32;
/** The last steps of the outage, in which a bounded publisher must have stopped trying. */
const QUIET_STEPS = 8;

interface Scenario {
  bus: RecordingBus;
  /** Lines the product wrote to the console while the scenario ran. */
  logs: string[];
  /** Exceptions an adapter threw, which fail the rules that read the scenario. */
  errors: string[];
}

const ISSUER = "https://accounts.conformance.invalid";

/** Run `fn` with console output captured into `into`; output still reaches the console. */
async function capturing<T>(into: string[], fn: () => Promise<T>): Promise<T> {
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = methods.map((m) => console[m]);
  const text = (args: unknown[]) => args.map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : safeJson(a))).join(" ");
  methods.forEach((m, i) => {
    console[m] = (...args: unknown[]) => {
      into.push(text(args));
      (saved[i] as (...a: unknown[]) => void).apply(console, args);
    };
  });
  try {
    return await fn();
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i] as never));
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function platformFor(bus: RecordingBus, issuer: string): FakePlatform {
  return { fetch: bus.fetch, eventsUrl: bus.eventsUrl, issuer };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Envelopes the publisher sent (every attempt), parsed. */
function envelopes(bus: RecordingBus): EventEnvelope[] {
  return bus.sent.map((s) => EventEnvelope.safeParse(s.event)).flatMap((e) => (e.success ? [e.data] : []));
}

const publishes = (bus: RecordingBus) => bus.sent.length;

export async function checkDelivery(t: DeliveryUnderTest): Promise<CheckResult[]> {
  const issuer = t.issuer ?? ISSUER;
  const start = t.now ?? Date.now();
  const scenario = async (run: (s: Scenario, p: PublisherUnderTest, platform: FakePlatform) => Promise<void>): Promise<Scenario> => {
    const bus = recordingBus({ app: t.app, issuer, ...(t.eventsUrl ? { eventsUrl: t.eventsUrl } : {}) });
    const s: Scenario = { bus, logs: [], errors: [] };
    try {
      const p = await t.fresh();
      await capturing(s.logs, () => run(s, p, platformFor(bus, issuer)));
    } catch (err) {
      s.errors.push(message(err));
    }
    return s;
  };
  /** An adapter call that may throw without ending the scenario: what it threw is kept. */
  const guarded = async (s: Scenario, what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      s.errors.push(`${what} threw: ${message(err)}`);
    }
  };

  // 1. A crash at the first call after the commit, then the schedule.
  let crashSent = 0;
  const crash = await scenario(async (s, p, platform) => {
    s.bus.setMode("down");
    // A write path may surface the dead network; the change itself has committed.
    await guarded(s, "change", () => p.change(platform));
    crashSent = publishes(s.bus);
    s.bus.setMode("ok");
    for (const after of [10 * 60_000, 60 * 60_000, 3 * 60 * 60_000]) {
      await guarded(s, "recover", () => p.recover(platform, start + after));
      if (s.bus.stored.length) break;
    }
  });

  // 2. An outage that never ends, then a redrive once the bus is back.
  let sameInstantExtra = -1;
  let quietExtra = -1;
  let letters: unknown[] | string = [];
  let redriven: unknown[] | string = [];
  let deadId: string | undefined;
  const outage = await scenario(async (s, p, platform) => {
    s.bus.setMode("unavailable");
    await guarded(s, "change", () => p.change(platform));
    await guarded(s, "recover", () => p.recover(platform, start));
    const before = publishes(s.bus);
    await guarded(s, "recover", () => p.recover(platform, start));
    sameInstantExtra = before > 0 ? publishes(s.bus) - before : -1;
    let quietFrom = 0;
    for (let i = 1; i <= OUTAGE_STEPS; i++) {
      if (i === OUTAGE_STEPS - QUIET_STEPS + 1) quietFrom = publishes(s.bus);
      await guarded(s, "recover", () => p.recover(platform, start + i * OUTAGE_STEP_MS));
    }
    quietExtra = publishes(s.bus) - quietFrom;
    letters = await p.deadLetters().catch((err) => `deadLetters threw: ${message(err)}`);
    deadId = envelopes(s.bus)[0]?.id;
    if (!deadId || typeof letters === "string") return;
    s.bus.setMode("ok");
    const back = start + (OUTAGE_STEPS + 1) * OUTAGE_STEP_MS;
    await guarded(s, "redrive", () => p.redrive(deadId!, back));
    for (const after of [1_000, 10 * 60_000, 60 * 60_000]) {
      await guarded(s, "recover", () => p.recover(platform, back + after));
      if (s.bus.stored.length) break;
    }
    redriven = await p.deadLetters().catch((err) => `deadLetters threw: ${message(err)}`);
  });

  // 3. A refusal no attempt changes (422 cycle).
  let refusedLetters: unknown[] | string = [];
  const refused = await scenario(async (s, p, platform) => {
    s.bus.setMode("refuse");
    await guarded(s, "change", () => p.change(platform));
    for (const after of [10 * 60_000, 3 * 60 * 60_000, 24 * 60 * 60_000]) await guarded(s, "recover", () => p.recover(platform, start + after));
    refusedLetters = await p.deadLetters().catch((err) => `deadLetters threw: ${message(err)}`);
  });

  const all = [crash, outage, refused];
  const failedAdapters = (s: Scenario) => (s.errors.length ? `; the adapters threw: ${s.errors.slice(0, 3).join("; ")}` : "");
  const listed = (ls: unknown[] | string, id: string | undefined): { letter?: DeadLetter; problem?: string } => {
    if (typeof ls === "string") return { problem: ls };
    if (!id) return { problem: "no event was ever sent" };
    for (const l of ls) {
      const parsed = DeadLetter.safeParse(l);
      if (parsed.success && parsed.data.eventId === id) return { letter: parsed.data };
    }
    const shapes = ls.map((l) => DeadLetter.safeParse(l)).filter((r) => !r.success);
    return { problem: `deadLetters() does not list ${id}${shapes.length ? ` (${shapes.length} entries are not DeadLetter: ${shapes[0]!.error!.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(", ")})` : ""}` };
  };

  const rules: Record<DeliveryRule, () => string | null> = {
    "delivery.change-survives-crash": () => {
      if (crash.bus.stored.length) return null;
      const tried = publishes(crash.bus);
      return `the change was never published: ${crashSent ? `the write path tried ${crashSent} times while the network was down, ` : ""}${tried - crashSent} attempts by recover in the three hours after${failedAdapters(crash)}. Write the event to an outbox in the change's own transaction and drain it from a schedule that outlives the process`;
    },
    "delivery.identity-stable": () => {
      // Each scenario starts on empty storage, so a record gets one identity per scenario.
      const drifting: string[] = [];
      let sent = 0;
      for (const s of all) {
        const keys = new Map<string, Set<string>>();
        for (const e of envelopes(s.bus)) {
          sent++;
          const record = `${e.type} ${e.subject ?? ""}`;
          keys.set(record, (keys.get(record) ?? new Set()).add(`${e.id} key ${e.idempotencykey ?? "none"}`));
        }
        for (const [record, k] of keys) if (k.size > 1) drifting.push(`${record} went out as ${[...k].join(", ")}`);
      }
      if (drifting.length) return `an event changed its id or idempotency key between attempts: ${drifting.join("; ")}. Fix both when the row is written, never per attempt`;
      return sent ? null : `no event was sent in any scenario${failedAdapters(crash)}`;
    },
    "delivery.backoff-respected": () => {
      if (sameInstantExtra < 0) return `the outage produced no attempt to judge${failedAdapters(outage)}`;
      return sameInstantExtra === 0 ? null : `a failed attempt was tried again ${sameInstantExtra} times at the same instant; wait retryDelayMs after each failure`;
    },
    "delivery.attempts-bounded": () => {
      if (quietExtra < 0) return `the outage scenario did not run${failedAdapters(outage)}`;
      if (!publishes(outage.bus)) return `no attempt was made during the outage${failedAdapters(outage)}`;
      return quietExtra === 0 ? null : `still ${quietExtra} attempts in the last day of a four day outage; stop after DEFAULT_DELIVERY_POLICY.maxAttempts and keep the row as a dead letter`;
    },
    "delivery.dead-letter-listed": () => {
      const { letter, problem } = listed(letters, deadId);
      if (problem) return `${problem}${failedAdapters(outage)}`;
      return letter!.error ? null : `the dead letter for ${deadId} says nothing about why; keep the last error (a status, never a token)`;
    },
    "delivery.redrive-publishes": () => {
      if (!deadId) return `no dead letter to redrive${failedAdapters(outage)}`;
      if (typeof redriven === "string") return redriven;
      if (!outage.bus.stored.some((e) => e.id === deadId)) return `after redrive(${deadId}) and the schedule, the bus never stored it${failedAdapters(outage)}`;
      const still = (redriven as unknown[]).map((l) => DeadLetter.safeParse(l)).find((r) => r.success && r.data.eventId === deadId && r.data.redrivenAt === undefined);
      return still ? `${deadId} was published but is still listed as a dead letter that was never redriven` : null;
    },
    "delivery.refusal-not-retried": () => {
      const sent = envelopes(refused.bus);
      if (!sent.length) return `nothing was sent while the bus refused${failedAdapters(refused)}`;
      const id = sent[0]!.id;
      const tries = sent.filter((e) => e.id === id).length;
      if (tries > 1) return `${id} was sent ${tries} times after the bus refused it (422 cycle); a refusal is final, make it a dead letter at once`;
      const { problem } = listed(refusedLetters, id);
      return problem ? `the refused event is not a dead letter: ${problem}` : null;
    },
    "delivery.calls-have-deadlines": () => {
      const bad = uniqueCalls(all.flatMap((s) => s.bus.requests.filter((q) => !q.deadline)));
      return bad.length ? `no deadline (init.signal) on ${bad.join(", ")}` : null;
    },
    "delivery.calls-traced": () => {
      const bad = uniqueCalls(all.flatMap((s) => s.bus.requests.filter((q) => !parseTraceparent(q.headers.traceparent))));
      return bad.length ? `no valid traceparent on ${bad.join(", ")}` : null;
    },
    "delivery.calls-logged": () => {
      const missing: RecordedRequest[] = [];
      for (const s of all)
        for (const q of s.bus.requests) {
          const trace = parseTraceparent(q.headers.traceparent)?.traceId;
          if (trace && !s.logs.some((l) => l.includes(trace))) missing.push(q);
        }
      return missing.length ? `no log line names the trace of ${uniqueCalls(missing).join(", ")}; log one line per call with its trace id` : null;
    },
  };

  return DELIVERY_RULES.map((id) => {
    const reason = t.notApplicable?.[id];
    if (reason !== undefined) return reason.trim() ? { id, ok: true, notApplicable: reason } : { id, ok: false, detail: "named not applicable without a reason" };
    try {
      const problem = rules[id]();
      return problem ? { id, ok: false, detail: problem } : { id, ok: true };
    } catch (err) {
      return { id, ok: false, detail: message(err) };
    }
  });
}

function uniqueCalls(requests: readonly RecordedRequest[]): string[] {
  return [...new Set(requests.map((q) => `${q.method} ${new URL(q.url).pathname}`))];
}
