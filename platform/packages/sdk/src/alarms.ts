import { AppId } from "@admetos/contracts";
import { erasures } from "./erasure.js";
import { pendingQueue } from "./queue.js";
import { retirementQueue } from "./retirement.js";
import type { AtomicStore, StoreReader } from "./storage.js";
import { boundedInteger } from "./transport.js";

/**
 * One replaceable, durable timer per owner. Awaiting a successful write
 * confirms the new schedule. A fired invocation must remain the runtime's
 * responsibility until the handler returns. If a write fails the previous
 * alarm must remain covered or the replacement must already be installed.
 * Use default durability options.
 */
export interface AlarmPort {
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface OwnerAlarmOptions {
  appId: string;
  store: AtomicStore;
  /** Exclusive to this coordinator and this serialized owner instance. */
  timer: AlarmPort;
  /** Watch scheduled receipt retirements only when the handler is approved to perform them. */
  includeRetirement?: boolean;
  /** Earliest additional deadline on this same store, if any. Synchronous and read-only. */
  additional?(tx: StoreReader): number | undefined;
  /** Recovery wake before entering producer or handler code. Default 30 s, maximum 24 h. */
  recoveryMs?: number;
  /** Delay before another page of overdue work. Default 1 s or recoveryMs if shorter. */
  yieldMs?: number;
  /** Maximum producers including those waiting to enter. One separate handler slot. Default 64. */
  maxActive?: number;
  now?: () => number;
}

export interface OwnerAlarms {
  /** Cover every producer, including a webhook that queues erasure and a manual redrive. */
  protect<T>(work: () => T | Promise<T>): Promise<T>;
  /** Call and await from the runtime's alarm handler. Do bounded, repeatable work. */
  wake<T>(maintenance: () => T | Promise<T>): Promise<T>;
  /** Earliest observed deadline. Does not arm, cancel or start work. */
  next(): number | undefined;
  /** Reconcile after importing an owner or repairing a runtime delivery failure. */
  repair(): Promise<number | undefined>;
}

/** A failed 'settle' follows completed work. Reconcile the outcome before acting again. */
export class AlarmError extends Error {
  readonly name = "AlarmError";
  constructor(readonly phase: "busy" | "arm" | "settle" | "repair") {
    super("Owner alarm " + phase);
  }
}

function instant(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid alarm time");
  return value;
}

/**
 * Use one instance for the lifetime of an exclusive actor, including its alarm
 * handler. This is not a lock for multiple processes or multiple alarm writers.
 * Only timer operations and a bounded local read are serialized here. The
 * producer, maintenance, network calls and SDK transactions run outside it.
 */
export function ownerAlarms(options: OwnerAlarmOptions): OwnerAlarms {
  const { store, timer, additional, now = Date.now } = options;
  const appId = AppId.parse(options.appId);
  const recovery = boundedInteger(options.recoveryMs ?? 30_000, 86_400_000);
  const pause = boundedInteger(options.yieldMs ?? Math.min(1000, recovery), recovery);
  const max = boundedInteger(options.maxActive ?? 64, 4096);
  if (typeof store?.transaction !== "function" || typeof timer?.getAlarm !== "function" ||
    typeof timer.setAlarm !== "function" || typeof timer.deleteAlarm !== "function" || typeof now !== "function" ||
    (additional !== undefined && typeof additional !== "function") ||
    (options.includeRetirement !== undefined && typeof options.includeRetirement !== "boolean")) {
    throw new TypeError("Invalid owner alarm configuration");
  }
  const queues = [pendingQueue(appId), erasures(appId)];
  if (options.includeRetirement) queues.push(retirementQueue(appId));
  let producers = 0, handling = false, active = 0;
  let tail = Promise.resolve();
  let repairing: Promise<number | undefined> | undefined;

  function next(): number | undefined {
    return store.transaction((tx) => {
      let due = additional?.(Object.freeze<StoreReader>({
        get: (key) => tx.get(key),
        due: (queue, through, limit, after) => tx.due(queue, through, limit, after),
      }));
      if (due !== undefined) {
        if (typeof due !== "number") {
          // A misconfigured async selector must not leak a rejected promise.
          void Promise.resolve(due).catch(() => {});
          throw new TypeError("Expected a synchronous deadline");
        }
        instant(due);
      }
      for (const queue of queues) {
        const first = tx.due(queue, Number.MAX_SAFE_INTEGER, 1)[0];
        if (first && (due === undefined || first.at < due)) due = instant(first.at);
      }
      return due;
    });
  }

  function serial<T>(step: () => Promise<T>): Promise<T> {
    const result = tail.then(step);
    tail = result.then(() => {}, () => {});
    return result;
  }

  async function existing() {
    const prior = await timer.getAlarm();
    return prior === null ? undefined : instant(prior);
  }

  async function cover() {
    try {
      const prior = await existing();
      const by = instant(instant(now()) + recovery);
      if (prior === undefined || prior > by) await timer.setAlarm(by);
      active++;
    } catch {
      throw new AlarmError("arm");
    }
  }

  async function align() {
    // Re-read after acquiring the timer turn. A queued cancellation based on
    // an earlier empty observation could otherwise clear a newer producer.
    const prior = await existing();
    const deadline = next();
    const time = instant(now());
    let at = deadline;
    if (at !== undefined && at <= time) {
      // Sustained writes must not keep pushing a ready queue into the future.
      at = Math.min(prior ?? Infinity, instant(time + pause));
    }
    if (active > 0) {
      // An empty queue says nothing about a producer that has not committed yet.
      at = Math.min(at ?? Infinity, prior ?? Infinity, instant(time + recovery));
    }
    if (prior !== at) {
      if (at === undefined) await timer.deleteAlarm();
      else await timer.setAlarm(at);
    }
    return at;
  }

  async function run<T>(alarm: boolean, work: () => T | Promise<T>): Promise<T> {
    if (typeof work !== "function") throw new TypeError("Expected owner work");
    if (alarm ? handling : producers >= max) throw new AlarmError("busy");
    if (alarm) handling = true;
    else producers++;
    try {
      await serial(cover);
      let completed = false;
      try {
        const result = await work();
        completed = true;
        return result;
      } finally {
        await serial(async () => {
          active--;
          // A failed operation may have committed. Preserve the confirmed
          // recovery alarm and let the original error reach the host.
          if (completed) {
            try { await align(); } catch { throw new AlarmError("settle"); }
          }
        });
      }
    } finally {
      if (alarm) handling = false;
      else producers--;
    }
  }

  return Object.freeze<OwnerAlarms>({
    protect: (work) => run(false, work),
    wake: (work) => run(true, work),
    next,
    repair() {
      repairing ??= serial(align).catch(() => { throw new AlarmError("repair"); })
        .finally(() => { repairing = undefined; });
      return repairing;
    },
  });
}
