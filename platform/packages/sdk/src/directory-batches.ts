import {
  AppId, CellPrefix, MAX_DIRECTORY_AGE_MS, MAX_PRINCIPAL_BATCH,
  PrincipalBatch, PrincipalBatchResult, PrincipalDecision, PrincipalQuery, argumentsHash,
} from "@admetos/contracts";
import { principalHome, type DirectoryOptions } from "./directory.js";
import { geometry, type Geometry, HOME_BITS } from "./geometry.js";
import { freezeJson, isObject } from "./json.js";
import { boundedInteger } from "./transport.js";

type Binding = { appId: string; layout: Geometry["layout"] };
type Check = DirectoryOptions["check"];
type Answer = PrincipalDecision | null;

export interface PrincipalBatchOptions extends Binding {
  /** Questions waiting or in flight including abandoned calls until the transport settles. 1–4096. */
  capacity: number;
  /** 1–32 questions per private request. Defaults to 32. */
  size?: number;
  /** Schedule the next microtask (0) or a 1–10 ms timer. A full group leaves immediately. */
  waitMs: number;
  /** Deadline from entry into this adapter, 1–5000 ms. The outer directory also charges earlier work. */
  timeoutMs: number;
  /** One authenticated destination. Exactly one promise, covering the full lifetime of the work. */
  send(batch: PrincipalBatch, signal: AbortSignal): Promise<PrincipalBatchResult | null>;
}

export interface PrincipalBatcher {
  /** Pass to registry.directory. Every call requires its own fresh nonce. */
  check: Check;
  /** In-flight questions still occupy space after cancellation and close. */
  stats(): Readonly<{ waiting: number; inFlight: number; requests: number; awaiting: number; closed: boolean }>;
  /** Refuse new work and stop waiting. A transport may outlive its callers. */
  close(): void;
}

function location(cut: Geometry, q: PrincipalQuery) {
  const home = principalHome(q.appId, q.orgId, q.actor);
  return { home, cell: cut.cell(parseInt(home.slice(3), 16)) };
}

function withinLimit(v: unknown): v is unknown[] {
  return Array.isArray(v) && v.length > 0 && v.length <= MAX_PRINCIPAL_BATCH;
}

/** Bind a private receiver to the actual owner. Authenticate and bound the body before calling it. */
export function bindPrincipalBatch(
  options: Binding & { cell: string; check: Check },
): (input: unknown, signal: AbortSignal) => Promise<PrincipalBatchResult | null> {
  const appId = AppId.parse(options.appId);
  if (!options.layout) throw new TypeError("Expected an explicit directory layout");
  const cut = geometry(options.layout);
  const cell = CellPrefix.parse(options.cell);
  const { check } = options;
  if (cut.cell(parseInt(cell.padEnd(HOME_BITS, "0"), 2)) !== cell || typeof check !== "function") {
    throw new TypeError("Expected a current directory cell and private authority");
  }
  return async (input, signal) => {
    try {
      if (signal.aborted || !isObject(input) || !withinLimit(input.questions)) return null;
      const batch = freezeJson(PrincipalBatch.parse(input));
      if (batch.appId !== appId || batch.cell !== cell || batch.layoutRevision !== cut.layout.revision) return null;
      // Validate all destinations before invoking even one private check.
      const targets = batch.questions.map((q) => location(cut, q));
      if (targets.some((at) => at.cell !== cell)) return null;
      const answers = await Promise.all(batch.questions.map(async (q, i): Promise<Answer> => {
        try {
          if (signal.aborted || Date.now() >= q.expiresAt * 1000) return null;
          const decision = await check(targets[i]!.home, q, signal);
          if (!decision || signal.aborted) return null;
          const d = PrincipalDecision.parse(decision);
          return d.queryHash === await argumentsHash(q) ? d : null;
        } catch {
          return null;
        }
      }));
      return signal.aborted ? null : freezeJson({ batchVersion: 1 as const, answers });
    } catch {
      return null;
    }
  };
}

type Timer = ReturnType<typeof setTimeout>;
type Entry = {
  query: PrincipalQuery;
  signal: AbortSignal;
  start: number;
  until: number;
  timer: Timer;
  stop(): void;
  finish(answer: Answer): void;
};
type Group = {
  key: string;
  cell: string;
  jobs: Set<Entry>;
  timer?: Timer;
  flight?: AbortController;
  done?: boolean;
};

/** Share envelope overhead within one application, workspace, cut and authenticated destination. */
export function batchPrincipalChecks(options: PrincipalBatchOptions): PrincipalBatcher {
  const appId = AppId.parse(options.appId);
  if (!options.layout) throw new TypeError("Expected an explicit directory layout");
  const cut = geometry(options.layout);
  const capacity = boundedInteger(options.capacity, 4096);
  const size = boundedInteger(options.size === undefined ? MAX_PRINCIPAL_BATCH : options.size, MAX_PRINCIPAL_BATCH);
  const timeoutMs = boundedInteger(options.timeoutMs, MAX_DIRECTORY_AGE_MS);
  const { waitMs, send } = options;
  if (waitMs !== 0) boundedInteger(waitMs, Math.min(10, timeoutMs - 1));
  if (typeof send !== "function") throw new TypeError("Expected a private batch transport");

  const reserved = new Set<string>();
  const waiting = new Map<string, Group>();
  const callers = new Set<Entry>();
  let tick = false, closed = false, requests = 0, inFlight = 0;

  function unschedule(group: Group) {
    if (group.timer !== undefined) clearTimeout(group.timer);
    waiting.delete(group.key);
  }

  function timely(job: Entry, now: number) {
    return !closed && !job.signal.aborted && now >= job.start && now < job.until;
  }

  async function dispatch(group: Group) {
    if (waiting.get(group.key) !== group) return;
    for (const job of group.jobs) if (!timely(job, Date.now())) job.stop();
    const sent = [...group.jobs];
    if (!sent.length) return;
    unschedule(group);
    group.flight = new AbortController();
    requests++;
    inFlight += sent.length;
    let verified: Answer[] = [];
    try {
      const batch = freezeJson({
        batchVersion: 1 as const, appId, orgId: sent[0]!.query.orgId, layoutRevision: cut.layout.revision,
        cell: group.cell, questions: sent.map((job) => job.query),
      });
      const result = await send(batch, group.flight.signal);
      if (!result || group.flight.signal.aborted || !withinLimit(result.answers) || result.answers.length !== sent.length) return;
      const { answers } = PrincipalBatchResult.parse(result);
      verified = await Promise.all(sent.map(async (job, i): Promise<Answer> => {
        const answer = answers[i];
        if (!answer || !group.jobs.has(job)) return null;
        return answer.queryHash === await argumentsHash(job.query) ? freezeJson(answer) : null;
      }));
    } catch {
      // A broken envelope or rejected transport closes this group. Never resubmit.
    } finally {
      group.done = true;
      requests--;
      inFlight -= sent.length;
      for (const [i, job] of sent.entries()) {
        reserved.delete(job.query.nonce);
        const d = verified[i], now = Date.now();
        job.finish(d && timely(job, now) && job.start <= d.checkedAt && d.checkedAt <= now && now < d.validUntil ? d : null);
      }
    }
  }

  function schedule(key: string, cell: string) {
    const group: Group = { key, cell, jobs: new Set() };
    waiting.set(key, group);
    if (waitMs) group.timer = setTimeout(() => void dispatch(group), waitMs);
    else if (!tick) {
      // One outstanding microtask even if many queued callers cancel synchronously.
      tick = true;
      queueMicrotask(() => {
        tick = false;
        for (const next of [...waiting.values()]) void dispatch(next);
      });
    }
    return group;
  }

  const check: Check = async (home, input, signal) => {
    const start = Date.now();
    if (closed || signal.aborted || reserved.size >= capacity) return null;
    let query: PrincipalQuery, at: ReturnType<typeof location>;
    try {
      query = freezeJson(PrincipalQuery.parse(input));
      at = location(cut, query);
    } catch {
      return null;
    }
    const until = Math.min(start + timeoutMs, query.expiresAt * 1000);
    const now = Date.now();
    if (query.appId !== appId || home !== at.home || reserved.has(query.nonce) || now < start || now >= until ||
        closed || signal.aborted || reserved.size >= capacity) return null;
    const key = JSON.stringify([query.orgId, at.cell]);
    const group = waiting.get(key) ?? schedule(key, at.cell);
    return new Promise<Answer>((resolve) => {
      const job: Entry = {
        query, signal, start, until,
        timer: setTimeout(() => job.stop(), until - now),
        stop() { job.finish(null); },
        finish(answer) {
          if (!group.jobs.delete(job)) return;
          callers.delete(job);
          clearTimeout(job.timer);
          signal.removeEventListener("abort", job.stop);
          resolve(answer);
          if (!group.flight) {
            reserved.delete(query.nonce);
            if (!group.jobs.size) unschedule(group);
          } else if (!group.done && !group.jobs.size) {
            group.flight.abort();
          }
        },
      };
      reserved.add(query.nonce);
      callers.add(job);
      group.jobs.add(job);
      signal.addEventListener("abort", job.stop, { once: true });
      if (group.jobs.size === size) void dispatch(group);
    });
  };

  return Object.freeze({
    check,
    stats: () => Object.freeze({
      waiting: reserved.size - inFlight, inFlight, requests, awaiting: callers.size, closed,
    }),
    close() {
      closed = true;
      for (const job of callers) job.stop();
    },
  });
}
