import { describe, expect, it } from "vitest";
import { DEFAULT_HOP_LIMIT, EventEnvelope, chainFingerprint, parseOriginChain, type EventEnvelope as Envelope } from "@admetos/contracts";
import { createEvent } from "../src/events.js";
import { RateLimitCounter, memoryLimiter, durableObjectLimiter, type CounterNamespace } from "../src/ratelimit.js";
import {
  Coalescer,
  DedupeLedger,
  FanInBarrier,
  FlapGuard,
  SubjectSequencer,
  checkLoop,
  conditionHolds,
  deadBand,
  deliveryKey,
  deriveEvent,
  durableObjectDedupeStore,
  memoryDedupeStore,
  processOnce,
  reactionBudget,
  triggerFingerprint,
  type LedgerStorage,
  type ObjectNamespace,
} from "../src/safety.js";

/** Deterministic PRNG (mulberry32), so every property run is reproducible from its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! };
}
const SEEDS = Array.from({ length: 40 }, (_, i) => 1000 + i * 7919);

const ORG = "org_aaaaaaaa";
const TRACE = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01";

function origin(extra: Partial<Envelope> = {}): Envelope {
  return createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", subject: "urn:admetos:operate:task:t1", orgid: ORG, actortype: "user", actorid: "usr_ada00001", traceparent: TRACE, ...extra });
}
const agent = (n: string, verb = "noted", subject = "urn:admetos:operate:task:t1") => ({
  source: "adm://operate",
  type: `com.admetos.operate.task.${verb}`,
  subject,
  actortype: "agent" as const,
  actorid: `agt_${n}`,
});

describe("deriveEvent", () => {
  it("stamps causation, hop, correlation, chain, trace and a stable idempotency key", () => {
    const root = origin();
    const a = deriveEvent(root, agent("a"));
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(EventEnvelope.parse(a.event)).toBeTruthy();
    expect(a.event).toMatchObject({ causationid: root.id, correlationid: root.id, hopcount: 1, orgid: ORG });
    expect(parseOriginChain(a.event.originchain)).toEqual([{ actortype: "user", actorid: "usr_ada00001", fingerprint: chainFingerprint(root) }]);
    // Same trace, a new span.
    expect(a.event.traceparent!.split("-")[1]).toBe(TRACE.split("-")[1]);
    expect(a.event.traceparent).not.toBe(TRACE);
    // A redelivered trigger gives the same key, whatever the new event's id.
    const again = deriveEvent(root, agent("a"));
    expect(again.ok && again.event.idempotencykey).toBe(a.event.idempotencykey);
    expect(again.ok && again.event.id).not.toBe(a.event.id);
    // A different discriminator, actor or type is a different event.
    const other = deriveEvent(root, agent("a"), { key: "second" });
    expect(other.ok && other.event.idempotencykey).not.toBe(a.event.idempotencykey);

    const b = deriveEvent(a.event, agent("b", "reviewed"));
    expect(b.ok && b.event).toMatchObject({ causationid: a.event.id, correlationid: root.id, hopcount: 2 });
    expect(b.ok && parseOriginChain(b.event.originchain)!.map((e) => e.actorid)).toEqual(["usr_ada00001", "agt_a"]);
    expect(deliveryKey(a.event)).toBe(`idem:${ORG}:${a.event.idempotencykey}`);
  });

  it("refuses past the hop limit, as a value", () => {
    let e = origin();
    for (let hop = 1; hop <= DEFAULT_HOP_LIMIT; hop++) {
      const d = deriveEvent(e, agent(`n${hop}`, "noted", `urn:admetos:operate:task:t${hop}`));
      expect(d.ok, `hop ${hop}`).toBe(true);
      if (d.ok) e = d.event;
    }
    expect(deriveEvent(e, agent("late"))).toEqual({ ok: false, code: "hop_limit", hop: DEFAULT_HOP_LIMIT + 1, limit: DEFAULT_HOP_LIMIT });
    expect(deriveEvent(origin({ hopcount: 2 }), agent("x"), { hopLimit: 2 })).toMatchObject({ ok: false, code: "hop_limit" });
    // A configured limit is clamped to 1..16.
    expect(deriveEvent(origin(), agent("x"), { hopLimit: 0 }).ok).toBe(true);
  });

  it("refuses an event that closes a cycle: the same actor, type and subject earlier in the chain", () => {
    const root = origin();
    const a = deriveEvent(root, agent("a", "pinged"));
    if (!a.ok) throw new Error("a");
    const b = deriveEvent(a.event, agent("b", "ponged"));
    if (!b.ok) throw new Error("b");
    expect(deriveEvent(b.event, agent("a", "pinged"))).toMatchObject({ ok: false, code: "cycle", hop: 3 });
    // A different subject is not a cycle.
    expect(deriveEvent(b.event, agent("a", "pinged", "urn:admetos:operate:task:t2")).ok).toBe(true);
  });
});

describe("property: two agents ping-ponging are cut off", () => {
  it("on the same subject, at the first repeat (hop 3)", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const subject = `urn:admetos:operate:task:t${r.int(100)}`;
      let e = origin({ subject });
      let emitted = 0;
      let refusal: string | undefined;
      for (let turn = 0; turn < 100 && !refusal; turn++) {
        const d = deriveEvent(e, agent(turn % 2 ? "b" : "a", turn % 2 ? "ponged" : "pinged", subject));
        if (d.ok) (e = d.event), emitted++;
        else refusal = d.code;
      }
      expect(emitted).toBe(2);
      expect(refusal).toBe("cycle");
    }
  });

  it("with a fresh subject every turn, at the hop limit", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const limit = 1 + r.int(16);
      let e = origin();
      let emitted = 0;
      let refusal: string | undefined;
      for (let turn = 0; turn < 100 && !refusal; turn++) {
        const d = deriveEvent(e, agent(turn % 2 ? "b" : "a", "pinged", `urn:admetos:operate:task:x${turn}`), { hopLimit: limit });
        if (d.ok) (e = d.event), emitted++;
        else refusal = d.code;
      }
      expect(emitted).toBe(limit);
      expect(refusal).toBe("hop_limit");
    }
  });
});

describe("property: random agent graphs terminate within the hop limit", () => {
  it("every chain ends by the limit and none repeats an (actor, subject, type)", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const n = 2 + r.int(11);
      const limit = 1 + r.int(DEFAULT_HOP_LIMIT);
      // Each agent emits one verb, on a subject from a small pool, and reacts to the verbs of up to two others (mutual ones included).
      const agents = Array.from({ length: n }, (_, i) => ({ id: `a${i}`, verb: `v${i}`, listens: new Set<string>() }));
      for (const a of agents) for (let k = 0; k < 1 + r.int(2); k++) a.listens.add(`v${r.int(n)}`);
      const subjects = Array.from({ length: 1 + r.int(3) }, (_, i) => `urn:admetos:operate:task:s${i}`);
      const queue: Envelope[] = [origin({ type: "com.admetos.operate.task.v0" })];
      let processed = 0;
      while (queue.length) {
        const e = queue.shift()!;
        processed++;
        expect(e.hopcount ?? 0).toBeLessThanOrEqual(limit);
        const chain = parseOriginChain(e.originchain)!;
        expect(new Set(chain.map((c) => c.fingerprint)).size).toBe(chain.length);
        expect(chain.some((c) => c.fingerprint === chainFingerprint(e))).toBe(false);
        const verb = e.type.split(".").pop()!;
        for (const a of agents) {
          if (!a.listens.has(verb)) continue;
          const d = deriveEvent(e, agent(a.id, a.verb, r.pick(subjects)), { hopLimit: limit });
          if (d.ok) queue.push(d.event);
        }
        expect(processed).toBeLessThan(200_000);
      }
    }
  });
});

describe("dedupe: process each delivery once", () => {
  it("runs once, lets a crashed holder's lease lapse, and gives the key back on a throw", async () => {
    let now = 0;
    const store = memoryDedupeStore({ now: () => now });
    let runs = 0;
    expect(await processOnce(store, "k", async () => ++runs)).toEqual({ ran: true, value: 1 });
    expect(await processOnce(store, "k", async () => ++runs)).toEqual({ ran: false, state: "done" });
    await expect(processOnce(store, "j", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await processOnce(store, "j", async () => ++runs)).toEqual({ ran: true, value: 2 });
    // A holder that crashed without abandoning: busy until the lease lapses, then the next delivery runs it.
    expect(await store.begin("c", 1000)).toBe("started");
    expect(await processOnce(store, "c", async () => ++runs)).toEqual({ ran: false, state: "busy" });
    now += 1000;
    expect(await processOnce(store, "c", async () => ++runs)).toEqual({ ran: true, value: 3 });
  });

  it("property: redelivery with random crashes completes each key exactly once (memory and Durable Object)", async () => {
    const storage = (): LedgerStorage => {
      const m = new Map<string, unknown>();
      return {
        async get<T>(k: string) {
          return m.get(k) as T | undefined;
        },
        async put(k: string, v: unknown) {
          m.set(k, v);
        },
        async delete(k: string) {
          return m.delete(k);
        },
        async list<T>({ prefix, limit }: { prefix: string; limit: number }) {
          return new Map([...m].filter(([k]) => k.startsWith(prefix)).slice(0, limit)) as Map<string, T>;
        },
      };
    };
    for (const seed of SEEDS.slice(0, 12)) {
      for (const kind of ["memory", "object"] as const) {
        const r = rng(seed);
        const ledger = new DedupeLedger({ storage: storage() });
        const ns: ObjectNamespace = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => ledger.fetch(new Request(url, init)) }) };
        const store = kind === "memory" ? memoryDedupeStore() : durableObjectDedupeStore(ns, "operate:org");
        const effects = new Map<string, number>();
        const keys = Array.from({ length: 20 }, (_, i) => `evt_${i}`);
        // Every key is delivered until a delivery completes it; a delivery may crash before or after its effect.
        const outstanding = new Set(keys);
        for (let round = 0; round < 200 && outstanding.size; round++) {
          await Promise.all(
            [...outstanding].map(async (k) => {
              try {
                const out = await processOnce(
                  store,
                  k,
                  async () => {
                    if (r.next() < 0.3) throw new Error("crash before the effect");
                    // The effect itself is idempotent on the key (as the bus is on idempotencykey).
                    effects.set(k, 1);
                    if (r.next() < 0.3) throw new Error("crash after the effect");
                    return true;
                  },
                  { leaseMs: 60_000 },
                );
                if (out.ran || out.state === "done") outstanding.delete(k);
              } catch {
                // the bus redelivers
              }
            }),
          );
        }
        expect(outstanding.size).toBe(0);
        expect([...effects.keys()].sort()).toEqual([...keys].sort());
        for (const k of keys) expect(await store.begin(k, 1000)).toBe("done");
      }
    }
  });
});

describe("property: a burst on one subject produces a bounded number of reactions", () => {
  it("1000 events on one subject coalesce to at most one reaction per max wait, and the last value wins", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const windowMs = 1000 + r.int(30_000);
      const maxWaitMs = windowMs + r.int(120_000);
      const c = new Coalescer<number>({ windowMs, maxWaitMs });
      let now = 0;
      const flushed: { value: number; count: number; firstAt: number; lastAt: number }[] = [];
      for (let i = 0; i < 1000; i++) {
        now += r.int(3) === 0 ? r.int(2 * windowMs) : r.int(200);
        flushed.push(...c.due(now));
        c.offer("urn:admetos:operate:task:t1", i, now);
      }
      const span = now;
      flushed.push(...c.due(Infinity));
      expect(c.size).toBe(0);
      // Nothing lost, nothing duplicated.
      expect(flushed.reduce((s, f) => s + f.count, 0)).toBe(1000);
      expect(flushed.at(-1)!.value).toBe(999);
      // Each reaction stands for a window: either a gap of windowMs closed it, or maxWait did.
      for (const f of flushed) expect(f.lastAt - f.firstAt).toBeLessThanOrEqual(maxWaitMs);
      // Consecutive reactions start at least windowMs apart, so the count is bounded by the span.
      for (let i = 1; i < flushed.length; i++) expect(flushed[i]!.firstAt - flushed[i - 1]!.firstAt).toBeGreaterThanOrEqual(windowMs);
      expect(flushed.length).toBeLessThanOrEqual(Math.floor(span / windowMs) + 1);
      // A continuous burst (no gap of windowMs) costs at most span/maxWait + 1 reactions.
      const steady = new Coalescer<number>({ windowMs, maxWaitMs });
      let t = 0;
      let reactions = 0;
      for (let i = 0; i < 1000; i++) {
        t += r.int(Math.min(200, windowMs));
        reactions += steady.due(t).length;
        steady.offer("s", i, t);
      }
      reactions += steady.due(Infinity).length;
      expect(reactions).toBeLessThanOrEqual(Math.floor(t / maxWaitMs) + 1);
    }
  });

  it("keeps a bounded number of keys, firing the soonest due early rather than dropping it", () => {
    const c = new Coalescer<string>({ windowMs: 10, maxWaitMs: 100, maxKeys: 2 });
    expect(c.offer("a", "1", 0)).toBeUndefined();
    expect(c.offer("b", "1", 5)).toBeUndefined();
    expect(c.offer("c", "1", 6)).toMatchObject({ key: "a", count: 1 });
    expect(c.size).toBe(2);
    expect(Coalescer.from({ windowMs: 10, maxWaitMs: 100 }, c.toJSON()).due(1000).map((f) => f.key)).toEqual(["b", "c"]);
  });
});

describe("fan-in barrier", () => {
  it("fires once when N distinct members arrive, ignoring redeliveries and late arrivals", () => {
    const b = new FanInBarrier<number>();
    expect(b.open("root", { expect: 3, timeoutMs: 1000 }, 0)).toBe(true);
    expect(b.open("root", { expect: 3, timeoutMs: 1000 }, 0)).toBe(false);
    expect(b.arrive("root", "c1", 1, 10)).toBeNull();
    expect(b.arrive("root", "c1", 1, 11)).toBeNull();
    expect(b.arrive("root", "c2", 2, 12)).toBeNull();
    expect(b.arrive("root", "c3", 3, 13)).toEqual({ id: "root", reason: "complete", values: { c1: 1, c2: 2, c3: 3 }, missing: [], expected: 3 });
    expect(b.arrive("root", "c4", 4, 14)).toBeNull();
    expect(b.open("root", { expect: 1, timeoutMs: 1 }, 20)).toBe(false);
  });

  it("times out with what arrived and names the missing members", () => {
    const b = new FanInBarrier<string>();
    b.open("p", { members: ["x", "y", "z"], timeoutMs: 100 }, 0);
    expect(b.arrive("p", "stranger", "?", 1)).toBeNull();
    b.arrive("p", "y", "Y", 2);
    expect(b.expired(99)).toEqual([]);
    expect(b.expired(100)).toEqual([{ id: "p", reason: "timeout", values: { y: "Y" }, missing: ["x", "z"], expected: 3 }]);
    expect(b.pending).toBe(0);
  });

  it("property: fires exactly once whatever the order, duplicates and timing", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const n = 1 + r.int(10);
      const b = new FanInBarrier<number>();
      b.open("x", { expect: n, timeoutMs: 1000 }, 0);
      let fired = 0;
      for (let t = 0; t < 1500; t += 1 + r.int(20)) {
        if (b.arrive("x", `m${r.int(n + 2)}`, t, t)) fired++;
        fired += b.expired(t).length;
      }
      fired += b.expired(10_000).length;
      expect(fired).toBe(1);
    }
  });
});

describe("property: budgets hold under concurrency", () => {
  const counterNamespace = (): CounterNamespace => {
    const objects = new Map<string, RateLimitCounter>();
    return {
      idFromName: (n) => n,
      get: (id) => {
        const key = String(id);
        let o = objects.get(key);
        if (!o) objects.set(key, (o = new RateLimitCounter()));
        return { fetch: (url, init) => o!.fetch(new Request(url, init)) };
      },
    };
  };

  it("never admits more than the pair cap or the org cap, memory or Durable Object", async () => {
    for (const seed of SEEDS.slice(0, 10)) {
      for (const limiter of [memoryLimiter({ now: () => 1_800_000_000_000 }), durableObjectLimiter(counterNamespace())]) {
        const r = rng(seed);
        const budget = reactionBudget(limiter, { windowSeconds: 3600, defaults: { react: { principal: 5, org: 40 } }, orgs: {} });
        const agents = Array.from({ length: 2 + r.int(8) }, (_, i) => `agt_${i}`);
        const asks = Array.from({ length: 400 }, () => ({ org: ORG, from: r.pick(agents), to: r.pick(agents) }));
        const answers = await Promise.all(asks.map((a) => budget.admit(a)));
        const perPair = new Map<string, number>();
        let total = 0;
        answers.forEach((d, i) => {
          if (!d.ok) return;
          total++;
          const k = `${asks[i]!.from}>${asks[i]!.to}`;
          perPair.set(k, (perPair.get(k) ?? 0) + 1);
        });
        expect(total).toBeLessThanOrEqual(40);
        for (const n of perPair.values()) expect(n).toBeLessThanOrEqual(5);
        // The caps are used, not just respected: a refusal names the limit that held.
        expect(answers.filter((d) => !d.ok).every((d) => !d.ok && (d.limit === "pair" || d.limit === "org"))).toBe(true);
      }
    }
  });

  it("fails closed when the limiter cannot answer, unless told otherwise", async () => {
    const broken = { take: async () => Promise.reject(new Error("down")) };
    expect(await reactionBudget(broken).admit({ org: ORG, from: "a", to: "b" })).toEqual({ ok: false, limit: "unavailable", retryAfterSeconds: 5 });
    expect(await reactionBudget(broken, undefined, { onError: "open" }).admit({ org: ORG, from: "a", to: "b" })).toEqual({ ok: true });
  });

  it("caps per org from configuration", async () => {
    const budget = reactionBudget(memoryLimiter({ now: () => 0 }), { windowSeconds: 3600, defaults: { react: { principal: 100, org: 100 } }, orgs: { [ORG]: { react: { org: 2 } } } });
    const got = [];
    for (let i = 0; i < 5; i++) got.push((await budget.admit({ org: ORG, from: `a${i}`, to: "b" })).ok);
    expect(got).toEqual([true, true, false, false, false]);
    expect((await budget.admit({ org: "org_other", from: "a", to: "b" })).ok).toBe(true);
  });
});

describe("anti-flap", () => {
  it("uses Operate's dead band: ten per cent, never under one", () => {
    expect(deadBand(3)).toBe(1);
    expect(deadBand(50)).toBe(5);
    expect(deadBand(Number.NaN)).toBe(1);
    expect(conditionHolds("at_least", 6, 6, false)).toBe(true);
    expect(conditionHolds("at_least", 6, 5, false)).toBe(false);
    expect(conditionHolds("at_least", 6, 5, true)).toBe(true);
    expect(conditionHolds("at_least", 6, 4, true)).toBe(false);
    expect(conditionHolds("at_most", 6, 7, true)).toBe(true);
    expect(conditionHolds("equals", 5, 5, true)).toBe(true);
    expect(conditionHolds("equals", 5, 4, true)).toBe(false);
    expect(conditionHolds("at_least", 6, Number.NaN, true)).toBe(false);
  });

  it("property: a value oscillating inside the band emits once, and every emission alternates", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const threshold = 1 + r.int(100);
      const band = deadBand(threshold);
      const g = new FlapGuard("at_least", threshold);
      expect(g.observe("k", threshold)).toBe("entered");
      for (let i = 0; i < 500; i++) expect(g.observe("k", threshold - r.next() * band)).toBeNull();
      // Any sequence: emissions alternate entered/left, never twice in a row.
      const h = new FlapGuard("at_least", threshold);
      let last: string | null = null;
      for (let i = 0; i < 500; i++) {
        const out = h.observe("k", threshold + (r.next() - 0.5) * 4 * band);
        if (out) {
          expect(out).not.toBe(last);
          last = out;
        }
      }
    }
  });
});

describe("loop breaker", () => {
  it("trips on the third identical trigger in ten minutes, and on runaway volume", () => {
    const fp = triggerFingerprint({ type: "com.admetos.operate.task.updated", subject: "t1", actortype: "agent", actorid: "agt_a" });
    let v = checkLoop(undefined, fp, 0);
    v = checkLoop(v.state, fp, 1000);
    expect(v.ok).toBe(true);
    expect(checkLoop(v.state, fp, 2000)).toMatchObject({ ok: false, reason: "repeated", count: 3 });
    expect(checkLoop(v.state, fp, 11 * 60_000).ok).toBe(true);
    let s = checkLoop(undefined, "x0", 0).state;
    for (let i = 1; i < 30; i++) s = checkLoop(s, `x${i}`, i * 1000).state;
    expect(checkLoop(s, "x30", 31_000)).toMatchObject({ ok: false, reason: "runaway", count: 31 });
  });
});

describe("subject sequencer", () => {
  it("property: releases each subject's events in order, once, whatever the arrival order and duplicates", () => {
    for (const seed of SEEDS) {
      const r = rng(seed);
      const subjects = ["s1", "s2", "s3"];
      const events = subjects.flatMap((s) => Array.from({ length: 30 }, (_, i) => ({ subject: s, subjectseq: i + 1 })));
      // Shuffle, keeping each subject's first event first (the sequencer starts where it first sees a subject).
      const firsts = events.filter((e) => e.subjectseq === 1);
      const rest = events.filter((e) => e.subjectseq !== 1);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = r.int(i + 1);
        [rest[i], rest[j]] = [rest[j]!, rest[i]!];
      }
      const dupes = rest.filter(() => r.next() < 0.2);
      const seq = new SubjectSequencer<{ subject: string; subjectseq: number }>({ gapTimeoutMs: 1_000_000 });
      const out = [...firsts, ...rest, ...dupes].flatMap((e, i) => seq.offer(e, i));
      for (const s of subjects) expect(out.filter((e) => e.subject === s).map((e) => e.subjectseq)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
      expect(seq.heldCount).toBe(0);
    }
  });

  it("skips a gap that never fills after the timeout", () => {
    const seq = new SubjectSequencer<{ subject: string; subjectseq: number }>({ gapTimeoutMs: 100 });
    expect(seq.offer({ subject: "s", subjectseq: 1 }, 0)).toHaveLength(1);
    expect(seq.offer({ subject: "s", subjectseq: 3 }, 10)).toEqual([]);
    expect(seq.expired(50)).toEqual([]);
    expect(seq.expired(110)).toEqual([{ subject: "s", subjectseq: 3 }]);
    expect(seq.offer({ subject: "s", subjectseq: 2 }, 120)).toEqual([]);
  });
});
