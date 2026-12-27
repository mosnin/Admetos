import { afterEach, describe, expect, it, vi } from "vitest";
import { argumentsHash, MAX_PRINCIPAL_BATCH, type PrincipalDecision, type PrincipalQuery } from "@admetos/contracts";
import { geometry } from "../src/geometry.js";
import {
  batchPrincipalChecks, bindPrincipalBatch, principalHome, type PrincipalBatch, type PrincipalBatcher,
  type PrincipalBatchOptions, type PrincipalBatchResult,
} from "../src/lifecycle.js";

const appId = "demo", orgId = "org_example1";
const base = { appId, layout: geometry().layout };
const none = { waiting: 0, inFlight: 0, awaiting: 0, requests: 0, closed: false };
const fresh = () => new AbortController().signal;
const options = { ...base, capacity: 128, waitMs: 0, timeoutMs: 5000 };
function question(i = 0, org = orgId): PrincipalQuery {
  const issuedAt = Math.floor(Date.now() / 1000);
  return {
    queryVersion: 1, nonce: crypto.randomUUID(), orgId: org, appId, issuedAt, expiresAt: issuedAt + 60,
    actor: i % 2 ? { kind: "agent", id: "agt_" + String(i).padStart(8, "0") }
      : { kind: "person", role: "admin", id: "usr_" + String(i).padStart(8, "0"), membershipVersion: 1, teams: [] },
  };
}

const route = (q: PrincipalQuery) => principalHome(q.appId, q.orgId, q.actor);
function submit(api: PrincipalBatcher, q = question(), signal = fresh()) {
  return api.check(route(q), q, signal);
}

async function yes(q: PrincipalQuery): Promise<PrincipalDecision> {
  const checkedAt = Date.now();
  return {
    queryHash: await argumentsHash(q), decisionVersion: 1,
    grant: { installationId: "private-1", revision: 1 }, checkedAt, validUntil: checkedAt + 5000,
  };
}

async function reply(batch: PrincipalBatch): Promise<PrincipalBatchResult> {
  return { batchVersion: 1, answers: await Promise.all(batch.questions.map(yes)) };
}

function barrier<T>() {
  let finish!: (value: T) => void;
  const work = new Promise<T>((resolve) => { finish = resolve; });
  return { work, finish };
}

afterEach(() => vi.useRealTimers());

describe("private directory batches", () => {
  it("enforces finite limits and a current receiver leaf", () => {
    for (const bad of [
      { capacity: 4097 }, { capacity: 0 }, { capacity: 1.5 }, { size: 33 }, { size: 0 }, { size: null },
      { waitMs: -1 }, { waitMs: 11 }, { waitMs: 1, timeoutMs: 1 }, { timeoutMs: NaN }, { timeoutMs: 5001 },
      { appId: "X" }, { layout: undefined }, { send: null }, { layout: { ...base.layout, revision: 0 } },
    ]) expect(() => batchPrincipalChecks({ ...options, send: reply, ...bad } as PrincipalBatchOptions)).toThrow();
    const layout = geometry().split("").split("1").layout;
    for (const cell of ["", "1", "01", "xxx", "0".repeat(25)]) {
      expect(() => bindPrincipalBatch({ appId, layout, cell, check: async () => null })).toThrow();
    }
    expect(MAX_PRINCIPAL_BATCH).toBe(32);
  });

  it("keeps applications, exact workspaces, cells and each nonce apart with irregular cuts", async () => {
    const cut = geometry().split("").split("0").split("00");
    const mutable = { ...cut.layout, splits: [...cut.layout.splits] };
    const sent: PrincipalBatch[] = [];
    const api = batchPrincipalChecks({ ...options, layout: mutable, size: 3, send: async (batch) => {
      sent.push(batch);
      return reply(batch);
    } });
    mutable.splits.splice(0);
    const queries = Array.from({ length: 80 }, (_, i) => question(i, i % 3 ? orgId : "org_example2"));
    const snapshots = structuredClone(queries);
    const pending = queries.map((q) => submit(api, q));
    for (const q of queries) q.actor.id = "usr_replaced";
    const results = await Promise.all(pending);
    expect(results.map((x) => x?.queryHash)).toEqual(await Promise.all(snapshots.map(argumentsHash)));
    const used = new Set<string>();
    for (const batch of sent) {
      expect(batch.layoutRevision).toBe(cut.layout.revision);
      expect(batch.appId).toBe(appId);
      expect(batch.questions.length).toBeLessThanOrEqual(3);
      expect(Object.isFrozen(batch)).toBe(true);
      for (const q of batch.questions) {
        expect(q.orgId).toBe(batch.orgId);
        expect(Object.isFrozen(q.actor)).toBe(true);
        expect(cut.cell(parseInt(route(q).slice(3), 16))).toBe(batch.cell);
        expect(used.has(q.nonce)).toBe(false);
        used.add(q.nonce);
      }
    }
    expect(used.size).toBe(queries.length);
    expect(new Set(sent.map((b) => b.cell)).size).toBe(cut.cellCount);
    expect(api.stats()).toEqual(none);
  });

  it("flushes on full, closes a partial group on the next microtask and never caches answers", async () => {
    const send = vi.fn(reply);
    const api = batchPrincipalChecks({ ...options, send });
    const answers = Array.from({ length: 65 }, () => submit(api));
    expect(send).toHaveBeenCalledTimes(2);
    expect(api.stats()).toEqual({ ...none, waiting: 1, awaiting: 65, inFlight: 64, requests: 2 });
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(3);
    const all = await Promise.all(answers);
    expect(new Set(all.map((d) => d?.queryHash)).size).toBe(65);
    expect(all.every((d) => d && Object.isFrozen(d.grant))).toBe(true);
    expect(await submit(api)).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(4);
    expect(api.stats()).toEqual(none);
  });

  it("refuses malformed, duplicate, expired and misdirected questions before dispatch", async () => {
    const send = vi.fn(reply);
    const api = batchPrincipalChecks({ ...options, send });
    const q = question();
    const wrong = { ...q, appId: "other" };
    const c = new AbortController();
    c.abort();
    const expired = { ...q, issuedAt: 1, expiresAt: 2 };
    const answers = await Promise.all([
      api.check("v1/fffffff", q, fresh()), submit(api, wrong),
      api.check(route(q), { ...q, nonce: "abc" }, fresh()), submit(api, q, c.signal),
      api.check(route(q), { ...q, orgId: "bad\norg" }, fresh()), submit(api, expired),
    ]);
    expect(answers).toEqual(Array(6).fill(null));
    expect(send).not.toHaveBeenCalled();
    const good = submit(api, q);
    const duplicate = submit(api, q);
    expect(await duplicate).toBeNull();
    expect(await good).toBeTruthy();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ questions: [q] }), expect.any(AbortSignal));
  });

  it("removes a queued stop, reuses the slot and leaves no scheduled work on close", async () => {
    vi.useFakeTimers();
    const send = vi.fn(reply);
    const api = batchPrincipalChecks({ ...options, send, waitMs: 4, capacity: 1 });
    for (let i = 0; i < 100; i++) {
      const c = new AbortController();
      const answer = submit(api, question(), c.signal);
      expect(await submit(api)).toBeNull();
      c.abort();
      expect(await answer).toBeNull();
      expect(api.stats()).toEqual(none);
    }
    expect(vi.getTimerCount()).toBe(0);
    const last = submit(api);
    vi.advanceTimersByTime(3);
    api.close();
    api.close();
    expect(await last).toBeNull();
    expect(await submit(api)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    expect(api.stats()).toEqual({ ...none, closed: true });
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves the other caller live and counts both positions until the transport completes", async () => {
    const gate = barrier<void>();
    let flight!: AbortSignal;
    const api = batchPrincipalChecks({ ...options, size: 2, capacity: 2, send: async (batch, signal) => {
      flight = signal;
      await gate.work;
      return reply(batch);
    } });
    const a = new AbortController(), b = new AbortController(), second = question(1);
    const p = submit(api, question(), a.signal), q = submit(api, second, b.signal);
    a.abort();
    expect(await p).toBeNull();
    expect(flight.aborted).toBe(false);
    expect(api.stats()).toEqual({ ...none, inFlight: 2, requests: 1, awaiting: 1 });
    expect(await submit(api)).toBeNull();
    gate.finish();
    expect((await q)?.queryHash).toBe(await argumentsHash(second));
    expect(flight.aborted).toBe(false);
    expect(api.stats()).toEqual(none);
  });

  it("holds all abandoned positions through a late settlement even if every caller has gone", async () => {
    for (const mode of ["stop", "close", "expire"]) {
      vi.useFakeTimers();
      const gate = barrier<null>();
      let flight!: AbortSignal;
      const api = batchPrincipalChecks({ ...options, size: 2, capacity: 2, timeoutMs: 5, send: (_batch, signal) => {
        flight = signal;
        return gate.work;
      } });
      const c = new AbortController();
      const p = submit(api, question(1), c.signal), q = submit(api, question(2), c.signal);
      if (mode === "close") api.close();
      else if (mode === "stop") c.abort();
      else vi.advanceTimersByTime(5);
      expect(await Promise.all([p, q])).toEqual([null, null]);
      expect(flight.aborted).toBe(true);
      const idle = { ...none, closed: mode === "close" };
      expect(api.stats()).toEqual({ ...idle, inFlight: 2, requests: 1 });
      expect(await submit(api)).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      gate.finish(null);
      await gate.work;
      expect(api.stats()).toEqual(idle);
      vi.useRealTimers();
    }
  });

  it("refuses a malformed envelope or a misbound result without retry or permission transfer", async () => {
    for (const fault of ["wrong version", "truncated", "extra", "duplicate", "reversed", "alien", "throw", "reject", "null"]) {
      const send = vi.fn<PrincipalBatchOptions["send"]>((batch) => {
        if (fault === "throw") throw new Error("transport");
        if (fault === "reject") return Promise.reject(Error("offline"));
        if (fault === "null") return Promise.resolve(null);
        return reply(batch).then(async (result) => {
          if (fault === "wrong version") return { ...result, batchVersion: 2 as 1 };
          if (fault === "truncated") result.answers.pop();
          if (fault === "extra") result.answers.push(null);
          if (fault === "duplicate") result.answers[0] = result.answers[1]!;
          if (fault === "reversed") result.answers.reverse();
          if (fault === "alien") result.answers[1] = await yes(question(5));
          return result;
        });
      });
      const api = batchPrincipalChecks({ ...options, size: 2, send });
      const [a, b] = await Promise.all([submit(api), submit(api, question(1))]);
      expect(!!a, fault).toBe(fault === "alien");
      expect(b, fault).toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
      expect(api.stats()).toEqual(none);
    }
  });

  it("charges the full wait and checks each deadline even when a timer has not run", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 27);
    vi.setSystemTime(start);
    const result = barrier<PrincipalBatchResult>();
    const transmit = vi.fn<PrincipalBatchOptions["send"]>(() => result.work);
    const api = batchPrincipalChecks({ ...options, waitMs: 5, timeoutMs: 10, send: transmit });
    const a = question(1), b = question(2);
    const first = submit(api, a);
    vi.advanceTimersByTime(4);
    const second = submit(api, b);
    expect(transmit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(transmit).toHaveBeenCalledTimes(1);
    const answers = await Promise.all([yes(a), yes(b)]);
    vi.setSystemTime(start + 10);
    result.finish({ batchVersion: 1, answers });
    expect(await first).toBeNull();
    expect(await second).toEqual(answers[1]);
    expect(vi.getTimerCount()).toBe(0);
    expect(api.stats()).toEqual(none);
  });

  it("drops queued work when time advances past expiry or goes backwards", async () => {
    vi.useFakeTimers();
    const start = Date.UTC(2026, 11, 27);
    const send = vi.fn(reply);
    const api = batchPrincipalChecks({ ...options, send });
    vi.setSystemTime(start);
    const a = submit(api);
    vi.setSystemTime(start - 1);
    expect(await a).toBeNull();
    vi.setSystemTime(start);
    const b = submit(api, { ...question(), expiresAt: start / 1000 + 1 });
    vi.setSystemTime(start + 1000);
    expect(await b).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(api.stats()).toEqual(none);
  });

  it("rejects future, predated and expired observations even at a valid hash", async () => {
    vi.useFakeTimers();
    for (const offset of [-5000, -1, 1]) {
      const api = batchPrincipalChecks({ ...options, send: async (batch) => {
        const observation = await yes(batch.questions[0]!);
        observation.checkedAt += offset;
        observation.validUntil += offset;
        return { batchVersion: 1, answers: [observation] };
      } });
      expect(await submit(api)).toBeNull();
      expect(api.stats()).toEqual(none);
    }
  });

  it("rejects a whole misdirected envelope before invoking a single authority", async () => {
    const cut = geometry().split("").split("1");
    const byCell = (q: PrincipalQuery) => cut.cell(parseInt(route(q).slice(3), 16));
    const first = question();
    const cell = byCell(first);
    const next = Array.from({ length: 100 }, (_, n) => question(n + 1)).find((q) => byCell(q) !== cell)!;
    const current: PrincipalBatch = {
      batchVersion: 1, appId, layoutRevision: cut.layout.revision, cell, orgId, questions: [first],
    };
    const check = vi.fn(async (_home: string, q: PrincipalQuery) => yes(q));
    const receive = bindPrincipalBatch({ appId, layout: cut.layout, cell, check });
    for (const raw of [
      { ...current, cell: byCell(next) }, { ...current, appId: "other" }, { ...current, orgId: "org_example2" },
      { ...current, questions: [first, next] }, { ...current, questions: [first, first] },
      { ...current, appId: "other", questions: [{ ...first, appId: "other" }] },
      { ...current, layoutRevision: current.layoutRevision + 1 }, { ...current, questions: [] },
      { ...current, questions: Array(33).fill(first) }, { ...current, questions: [{ ...first, tool: "write" }] },
      { ...current, batchVersion: 0 }, null, undefined, [],
    ]) expect(await receive(raw, fresh())).toBeNull();
    const cancelled = new AbortController();
    cancelled.abort();
    expect(await receive(current, cancelled.signal)).toBeNull();
    expect(check).not.toHaveBeenCalled();
    expect((await receive(current, fresh()))?.answers[0]?.queryHash).toBe(await argumentsHash(first));
    expect(check).toHaveBeenCalledExactlyOnceWith(route(first), first, expect.any(AbortSignal));
  });

  it("isolates each per-item refusal, changed request or private store error at the receiver", async () => {
    const questions = Array.from({ length: 5 }, (_, i) => question(i));
    const receive = bindPrincipalBatch({ ...base, cell: "", check: async (home, q) => {
      expect(home).toBe(route(q));
      const i = questions.findIndex((x) => x.nonce === q.nonce);
      if (i === 1) throw new Error("unavailable");
      if (i === 2) return null;
      if (i === 3) return yes(questions[0]!);
      return yes(q);
    } });
    const batch: PrincipalBatch = { batchVersion: 1, appId, orgId, layoutRevision: 1, cell: "", questions };
    const result = await receive(batch, fresh());
    expect(result?.answers.map((a) => a?.queryHash ?? null)).toEqual([
      await argumentsHash(questions[0]), null, null, null, await argumentsHash(questions[4]),
    ]);
    expect(Object.isFrozen(result?.answers)).toBe(true);
  });
});
