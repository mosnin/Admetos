import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { DEFAULT_HOP_LIMIT, MAX_HOP_LIMIT } from "@admetos/contracts";
import { createEvent } from "../src/events.js";
import { FlapGuard, MAX_LOOP_LIMIT, SubjectSequencer, checkLoop, clampHopLimit, conditionHolds, deadBand, deriveEvent, derivedKey, type Comparison, type LoopLimits, type LoopState } from "../src/safety.js";

/**
 * Generated-input properties of the event safety kit (ADR 0024), alongside
 * the hand-seeded ones in safety.test.ts. Offline and deterministic: one fixed
 * seed (override with FC_SEED); a failure prints the seed and the shrunk
 * counterexample.
 */
/** No Node types in this package: read the environment without them. */
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const SEED = Number(env.FC_SEED ?? 20261208);
const RUNS = Number(env.FC_RUNS ?? 300);
const opts = { seed: SEED, numRuns: RUNS };
// Hundreds of generated cases are CPU-bound: on a busy machine they outlast the default 5 s, which says nothing about correctness.
vi.setConfig({ testTimeout: 60_000 });

const compare = fc.constantFrom<Comparison>("at_least", "at_most", "equals");
const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });

describe("property: dead band and threshold conditions", () => {
  it("the band is at least one unit, ten per cent beyond that, and the same for a threshold and its negation", () => {
    fc.assert(
      fc.property(finite, (t) => {
        expect(deadBand(t)).toBeGreaterThanOrEqual(1);
        expect(deadBand(t)).toBeCloseTo(Math.max(1, Math.abs(t) * 0.1));
        expect(deadBand(-t)).toBe(deadBand(t));
      }),
      opts,
    );
  });

  it("a condition that holds when it did not before also holds when it did (the band only widens it)", () => {
    fc.assert(
      fc.property(compare, finite, finite, (c, t, v) => {
        // Entering is the plain comparison: no band on the way in.
        expect(conditionHolds(c, t, v, false)).toBe(c === "at_least" ? v >= t : c === "at_most" ? v <= t : v === t);
        if (conditionHolds(c, t, v, false)) expect(conditionHolds(c, t, v, true)).toBe(true);
      }),
      opts,
    );
  });

  it("a value or threshold that is not a finite number never holds", () => {
    const bad = fc.constantFrom(NaN, Infinity, -Infinity);
    fc.assert(
      fc.property(compare, bad, finite, fc.boolean(), (c, x, y, was) => {
        expect(conditionHolds(c, x, y, was)).toBe(false);
        expect(conditionHolds(c, y, x, was)).toBe(false);
      }),
      opts,
    );
  });

  it("a monitor's news alternates entered and left, starting with entered, and matches what it says holds", () => {
    fc.assert(
      fc.property(compare, fc.integer({ min: -50, max: 50 }), fc.array(fc.integer({ min: -80, max: 80 }), { maxLength: 60 }), (c, t, values) => {
        const g = new FlapGuard(c, t);
        let last: "entered" | "left" | null = null;
        for (const v of values) {
          const news = g.observe("k", v);
          if (news) {
            expect(news).toBe(last === "entered" ? "left" : "entered");
            last = news;
          }
          expect(g.holds("k")).toBe(last === "entered");
        }
      }),
      opts,
    );
  });

  it("once entered, a value that stays within the band of an at_least or at_most threshold never leaves", () => {
    fc.assert(
      fc.property(fc.constantFrom<Comparison>("at_least", "at_most"), fc.integer({ min: -1000, max: 1000 }), fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 40 }), (c, t, fractions) => {
        const g = new FlapGuard(c, t);
        expect(g.observe("k", t)).toBe("entered");
        const band = deadBand(t);
        for (const f of fractions) {
          const v = c === "at_least" ? t - f * band : t + f * band;
          expect(g.observe("k", v)).toBeNull();
        }
      }),
      opts,
    );
  });
});

describe("property: the loop breaker", () => {
  // Limits past what the state can count (MAX_LOOP_LIMIT) included: they must still trip, at MAX_LOOP_LIMIT.
  const limit = (small: number) => fc.oneof(fc.integer({ min: 1, max: small }), fc.integer({ min: MAX_LOOP_LIMIT - 2, max: 1_000 }));
  const limits = fc.record({ maxRepeats: limit(5), windowMs: fc.integer({ min: 1_000, max: 1_800_000 }), maxPerHour: limit(150) });
  // Bursts (gaps of seconds) as well as quiet stretches, long enough to pass MAX_LOOP_KEPT in an hour.
  const gap = fc.oneof(fc.integer({ min: 0, max: 5_000 }), fc.integer({ min: 0, max: 400_000 }));
  const triggers = fc.array(fc.record({ fp: fc.constantFrom("a", "b", "c", "d"), gap }), { maxLength: 420 });
  const effective = (n: number) => Math.min(n, MAX_LOOP_LIMIT);

  it("never lets more than maxRepeats identical triggers run inside one window, or more than maxPerHour in an hour", () => {
    fc.assert(
      fc.property(limits, triggers, (l: LoopLimits, ts) => {
        let state: LoopState | undefined;
        let now = 1_000_000_000;
        const ran: Array<{ at: number; fp: string }> = [];
        for (const t of ts) {
          now += t.gap;
          const v = checkLoop(state, t.fp, now, l);
          state = v.state;
          if (v.ok) ran.push({ at: now, fp: t.fp });
        }
        // Two pointers over the runs (in time order): how many ran inside each one's window and hour.
        let hourStart = 0;
        const windowStart = new Map<string, number[]>();
        ran.forEach((r, i) => {
          while (ran[hourStart]!.at <= r.at - 3_600_000) hourStart++;
          expect(i - hourStart + 1).toBeLessThanOrEqual(effective(l.maxPerHour));
          const mine = windowStart.get(r.fp) ?? [];
          mine.push(r.at);
          windowStart.set(r.fp, mine.filter((at) => at > r.at - l.windowMs));
          expect(windowStart.get(r.fp)!.length).toBeLessThanOrEqual(effective(l.maxRepeats));
        });
      }),
      { ...opts, numRuns: Math.min(RUNS, 150) },
    );
  });

  it("a flood past what the state keeps trips however high the hourly limit is set", () => {
    fc.assert(
      fc.property(fc.oneof(fc.integer({ min: MAX_LOOP_LIMIT, max: 1_000_000 }), fc.constantFrom(Infinity, NaN)), fc.integer({ min: 1, max: 10_000 }), (maxPerHour, step) => {
        let state: LoopState | undefined;
        let tripped = 0;
        // Distinct fingerprints, so only the hourly limit can trip; all inside one hour.
        for (let i = 0; i < MAX_LOOP_LIMIT + 50; i++) {
          const v = checkLoop(state, `fp${i}`, 1_000_000_000 + i * Math.min(step, 3_000_000 / (MAX_LOOP_LIMIT + 50)), { maxRepeats: 2, windowMs: 60_000, maxPerHour });
          state = v.state;
          if (!v.ok) {
            expect(v.reason).toBe("runaway");
            tripped++;
          } else expect(tripped).toBe(0);
        }
        expect(tripped).toBe(50);
      }),
      opts,
    );
  });

  it("is pure: the same history and trigger give the same verdict", () => {
    fc.assert(
      fc.property(limits, triggers, (l, ts) => {
        let a: LoopState | undefined;
        let b: LoopState | undefined;
        let now = 5_000_000;
        for (const t of ts) {
          now += t.gap;
          const x = checkLoop(a, t.fp, now, l);
          const y = checkLoop(b ? structuredClone(b) : undefined, t.fp, now, l);
          expect(y).toEqual(x);
          a = x.state;
          b = y.state;
        }
      }),
      opts,
    );
  });
});

describe("property: the subject sequencer", () => {
  type E = { subject?: string; subjectseq?: number; n: number };
  const arrivals = fc
    .record({ n: fc.integer({ min: 1, max: 12 }), dupes: fc.array(fc.nat(), { maxLength: 8 }), expireAt: fc.array(fc.nat(), { maxLength: 4 }) })
    .chain(({ n, dupes, expireAt }) =>
      fc.tuple(fc.shuffledSubarray([...Array(n).keys()], { minLength: n, maxLength: n }), fc.constant(dupes.map((d) => d % n)), fc.constant(expireAt), fc.constant(n)),
    );

  it("releases each subject's events in increasing order with no duplicate, whatever arrives and whenever gaps time out", () => {
    fc.assert(
      fc.property(arrivals, ([order, dupes, expireAt, n]) => {
        const s = new SubjectSequencer<E>({ gapTimeoutMs: 10 });
        const out: E[] = [];
        let now = 0;
        const stream = [...order, ...dupes];
        stream.forEach((seq, i) => {
          now += 3;
          out.push(...s.offer({ subject: "urn:x", subjectseq: seq, n: i }, now));
          if (expireAt.includes(i)) out.push(...s.expired(now + 100));
        });
        out.push(...s.expired(now + 1_000));
        const seqs = out.map((e) => e.subjectseq!);
        for (let i = 1; i < seqs.length; i++) expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
        expect(seqs.every((x) => x >= 0 && x < n)).toBe(true);
        // The first arrival sets the start; nothing behind it is released, and nothing is left held.
        expect(seqs.every((x) => x >= order[0]!)).toBe(true);
        expect(s.heldCount).toBe(0);
        // With no gap timed out early, everything from the start on is released.
        if (!expireAt.some((i) => i < stream.length)) expect(seqs).toEqual([...Array(n).keys()].filter((x) => x >= order[0]!));
      }),
      opts,
    );
  });

  it("releases everything, once and in order, when the first event arrives first and no gap times out", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 15 }), fc.integer(), (n, seed) => {
        let x = seed >>> 0;
        const rand = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
        const rest = [...Array(n).keys()].slice(1);
        for (let i = rest.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [rest[i], rest[j]] = [rest[j]!, rest[i]!];
        }
        const s = new SubjectSequencer<E>({ gapTimeoutMs: 1_000_000 });
        const out = [0, ...rest, ...rest].flatMap((seq, i) => s.offer({ subject: "urn:y", subjectseq: seq, n: i }, i));
        expect(out.map((e) => e.subjectseq)).toEqual([...Array(n).keys()]);
      }),
      opts,
    );
  });
});

describe("property: derived events", () => {
  const ORG = "org_aaaaaaaa";
  // Identifiers as the envelope schema admits them: no NUL, which derivedKey uses as its separator.
  const part = fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !s.includes("\u0000"));

  it("the idempotency key is a function of trigger, actor, type, subject and key, and differs when any of them does", () => {
    const input = fc.record({ id: part, actortype: fc.constantFrom("agent", "user", "system"), actorid: part, type: part, subject: fc.option(part, { nil: undefined }), key: fc.option(part, { nil: undefined }) });
    fc.assert(
      fc.property(input, input, (a, b) => {
        const ka = derivedKey({ orgid: ORG, id: a.id }, a, a.key);
        expect(derivedKey({ orgid: ORG, id: a.id }, { ...a }, a.key)).toBe(ka);
        expect(ka).toMatch(/^drv_/);
        const same = a.id === b.id && a.actortype === b.actortype && a.actorid === b.actorid && a.type === b.type && (a.subject ?? "") === (b.subject ?? "") && (a.key ?? "") === (b.key ?? "");
        if (!same) expect(derivedKey({ orgid: ORG, id: b.id }, b, b.key)).not.toBe(ka);
      }),
      opts,
    );
  });

  it("clamps any hop limit into 1..MAX_HOP_LIMIT, and a missing or fractional one to the default", () => {
    fc.assert(
      fc.property(fc.oneof(fc.integer(), fc.double(), fc.constant(undefined)), (l) => {
        const c = clampHopLimit(l);
        expect(Number.isInteger(c) && c >= 1 && c <= MAX_HOP_LIMIT).toBe(true);
        if (l === undefined || !Number.isInteger(l)) expect(c).toBe(DEFAULT_HOP_LIMIT);
      }),
      opts,
    );
  });

  it("a chain of reactions counts one hop each, keeps its origin and stops at the limit", () => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 20 }), fc.integer({ min: 1, max: 25 }), (limit, length) => {
        const origin = createEvent({ source: "adm://operate", type: "com.admetos.operate.task.created", subject: "urn:admetos:operate:task:t1", orgid: ORG, actortype: "user", actorid: "usr_ada00001" });
        let trigger = origin;
        let refused = false;
        for (let i = 0; i < length && !refused; i++) {
          // A fresh actor and type each hop, so only the hop limit can stop the chain.
          const d = deriveEvent(trigger, { source: "adm://operate", type: `com.admetos.operate.task.step${i}`, subject: "urn:admetos:operate:task:t1", actortype: "agent", actorid: `agt_${i}` }, { hopLimit: limit });
          if (!d.ok) {
            expect(d.code).toBe("hop_limit");
            expect(i + 1).toBe(clampHopLimit(limit) + 1);
            refused = true;
            break;
          }
          expect(d.event.hopcount).toBe(i + 1);
          expect(d.event.causationid).toBe(trigger.id);
          expect(d.event.correlationid).toBe(origin.id);
          trigger = d.event;
        }
        if (!refused) expect(length).toBeLessThanOrEqual(clampHopLimit(limit));
      }),
      opts,
    );
  });
});
