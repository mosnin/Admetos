import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  ChangeProposal,
  REGRESSION_MIN_GRADED,
  ReplayReport,
  acceptanceProblems,
  compareScores,
  countOutcomes,
  headOf,
  nextVersion,
  onlyStricter,
  opensProposal,
  proposalEventProblems,
  proposalEventType,
  scoreOf,
  scorecardOf,
  type ChangeVersion,
  type OutcomeCounts,
} from "../src/index.js";

const SEED = 20261208;
const H = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
const counts = (met: number, missed: number, refuted = 0, unevaluable = 0): OutcomeCounts => ({ met, missed, refuted, unevaluable });
const arbCounts = fc.record({ met: fc.nat(400), missed: fc.nat(400), refuted: fc.nat(200), unevaluable: fc.nat(50) });

describe("scores (ADR 0047)", () => {
  it("weighs a refuted verdict as two failures and ignores unevaluable", () => {
    expect(scoreOf(counts(8, 0, 1, 5))).toMatchObject({ graded: 9, trials: 10, rate: 0.8 });
    expect(scoreOf(counts(0, 0, 0, 9))).toEqual({ graded: 0, trials: 0, rate: null, lower: null, upper: null });
    expect(countOutcomes(["met", "met", "refuted", "unevaluable"])).toEqual(counts(2, 0, 1, 1));
  });

  it("puts the rate inside its interval, both within [0, 1]", () => {
    fc.assert(
      fc.property(arbCounts, (c) => {
        const s = scoreOf(c);
        if (s.trials === 0) return s.rate === null;
        return s.lower! >= 0 && s.upper! <= 1 && s.lower! <= s.rate! && s.rate! <= s.upper!;
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("is the same bytes for the same counts", () => {
    fc.assert(
      fc.property(arbCounts, (c) => JSON.stringify(scoreOf(c)) === JSON.stringify(scoreOf({ ...c }))),
      { seed: SEED, numRuns: 200 },
    );
  });

  it("refuses a window that ends before it starts", () => {
    const subject = { kind: "agent" as const, ref: "agt_1", version: "openai/gpt", capability: "operate_create_task" };
    expect(() => scorecardOf(subject, { from: "2026-12-08T00:00:00Z", to: "2026-12-01T00:00:00Z" }, counts(1, 1))).toThrow();
    expect(scorecardOf(subject, { from: "2026-12-01T00:00:00Z", to: "2026-12-08T00:00:00Z" }, counts(3, 1)).score.rate).toBe(0.75);
  });
});

describe("regressions (ADR 0047)", () => {
  it("never regresses on too little evidence", () => {
    fc.assert(
      fc.property(arbCounts, fc.nat(REGRESSION_MIN_GRADED - 1), fc.boolean(), (b, n, was) => {
        const thin = counts(0, n);
        return compareScores(b, thin, was).state === "insufficient" && compareScores(thin, b, was).state === "insufficient";
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("never regresses against itself", () => {
    fc.assert(
      fc.property(arbCounts, fc.boolean(), (c, was) => compareScores(c, c, was).state !== "regressed" || was),
      { seed: SEED, numRuns: 300 },
    );
  });

  it("cannot be both regressed and improved, either way round", () => {
    fc.assert(
      fc.property(arbCounts, arbCounts, (a, b) => !(compareScores(a, b).state === "regressed" && compareScores(b, a).state === "regressed")),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("stays regressed as more failures arrive (monotone)", () => {
    fc.assert(
      fc.property(arbCounts, arbCounts, fc.nat(50), fc.nat(50), (b, c, more, worse) => {
        if (compareScores(b, c).state !== "regressed") return true;
        return compareScores(b, { ...c, missed: c.missed + more, refuted: c.refuted + worse }).state === "regressed";
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it("detects a clear drop and calls a clear rise improved", () => {
    expect(compareScores(counts(90, 10), counts(40, 60)).state).toBe("regressed");
    expect(compareScores(counts(40, 60), counts(90, 10)).state).toBe("improved");
    expect(compareScores(counts(90, 10), counts(88, 12)).state).toBe("steady");
  });

  it("does not flap on a subject oscillating at the edge (the dead band)", () => {
    // A stream held right at the entry line: whenever the current interval falls below the
    // baseline's, the next verdict is a success, otherwise a failure. Read without the dead band
    // it opens a proposal again and again; with it, once.
    const baseline = counts(160, 40);
    const line = scoreOf(baseline).lower!;
    const stream: ("met" | "missed")[] = [];
    const current = counts(0, 0);
    for (let i = 0; i < 1500; i++) {
      const below = current.met + current.missed >= REGRESSION_MIN_GRADED && scoreOf(current).upper! < line;
      const next = below ? "met" : "missed";
      current[next]++;
      stream.push(next);
    }
    const opens = (hysteresis: boolean) => {
      const c = counts(0, 0);
      let previous: ReturnType<typeof compareScores>["state"] | null = null;
      let opened = 0;
      for (const v of stream) {
        c[v]++;
        const now: ReturnType<typeof compareScores>["state"] = compareScores(baseline, c, hysteresis && previous === "regressed").state;
        if (opensProposal(previous, now)) opened++;
        previous = now;
      }
      return opened;
    };
    expect(opens(false)).toBeGreaterThan(3);
    expect(opens(true)).toBe(1);
  });
});

const NOW = "2026-12-08T12:00:00.000Z";
const replay = (over: Partial<ReplayReport> = {}) =>
  ReplayReport.parse({
    version: 1,
    candidate: H(2),
    current: H(1),
    window: { from: "2026-11-08T00:00:00Z", to: NOW },
    sampled: 10,
    unreplayable: 0,
    unchanged: 7,
    changed: 3,
    stricter: 3,
    looser: 0,
    transitions: { "allow>require_approval": 3 },
    graded: { stricterOnRefuted: 2, stricterOnMissed: 0, stricterOnMet: 1, looserOnRefuted: 0, looserOnMet: 0 },
    examples: ["dec_1"],
    at: NOW,
    ...over,
  });

const proposal = (over: Record<string, unknown> = {}) =>
  ChangeProposal.parse({
    version: 1,
    id: "urn:admetos:govern:proposal:prp_1",
    target: { kind: "policy", ref: "urn:admetos:govern:policy:pol_1", from: H(1) },
    to: H(2),
    summary: ["Hold operate_send_email by Ledger bot for an admin's approval"],
    reason: { kind: "requested" },
    proposer: { kind: "system", id: "govern" },
    replay: replay(),
    state: "offered",
    createdAt: NOW,
    expiresAt: "2026-12-15T12:00:00.000Z",
    ...over,
  });

describe("proposals (ADR 0048)", () => {
  it("must be replayed against the version it changes", () => {
    expect(() => proposal({ replay: replay({ candidate: H(3) }) })).toThrow(/replay is of this candidate/);
    expect(() => proposal({ to: H(1) })).toThrow(/changes something/);
    expect(() => ReplayReport.parse({ ...replay(), unchanged: 1 })).toThrow(/add up to sampled/);
  });

  it("is accepted by a person, never by its proposer or by the system", () => {
    const p = proposal();
    expect(acceptanceProblems(p, { kind: "person", id: "usr_ada" }, NOW)).toEqual([]);
    expect(acceptanceProblems(proposal({ proposer: { kind: "agent", id: "agt_x" } }), { kind: "agent", id: "agt_x", mandate: "mnd_00000000000000000000000000" }, NOW)).toContain(
      "a proposer never accepts its own proposal",
    );
    expect(acceptanceProblems(p, { kind: "person", id: "usr_ada" }, "2026-12-16T00:00:00Z")).toContain("the proposal has expired");
  });

  it("lets a mandate accept only what makes things stricter, in full", () => {
    const agent = { kind: "agent" as const, id: "agt_reviewer", mandate: "mnd_00000000000000000000000000" };
    expect(acceptanceProblems(proposal(), agent, NOW)).toEqual([]);
    const looser = proposal({ replay: replay({ stricter: 2, looser: 1, transitions: { "deny>allow": 1, "allow>deny": 2 } }) });
    expect(acceptanceProblems(looser, agent, NOW).join()).toMatch(/only a person/);
    const partial = proposal({ replay: replay({ unreplayable: 1, unchanged: 6 }) });
    expect(onlyStricter(partial.replay)).toBe(false);
    expect(() => ChangeProposal.parse({ ...proposal(), state: "accepted", decidedAt: NOW, decidedBy: { kind: "agent", id: "agt_reviewer" } })).toThrow(/only under a mandate/);
  });

  it("never lets a mandate loosen: for any replay with a looser flip an agent is refused", () => {
    fc.assert(
      fc.property(fc.nat(20), fc.integer({ min: 1, max: 20 }), fc.nat(20), (stricter, looser, unchanged) => {
        const r = replay({ sampled: stricter + looser + unchanged, unchanged, changed: stricter + looser, stricter, looser, transitions: {} });
        return acceptanceProblems(proposal({ replay: r }), { kind: "agent", id: "agt_r", mandate: "mnd_00000000000000000000000000" }, NOW).length > 0;
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("versions (ADR 0048)", () => {
  const ada = { kind: "person" as const, id: "usr_ada" };
  const v1: ChangeVersion = { version: 1, target: { kind: "policy", ref: "urn:admetos:govern:policy:pol_1" }, seq: 1, hash: H(1), parent: null, by: ada, at: NOW };

  it("is a compare-and-set on the version in force", () => {
    const made = nextVersion([v1], proposal(), ada, NOW);
    expect(made).toMatchObject({ ok: true, version: { seq: 2, hash: H(2), parent: H(1), proposal: "urn:admetos:govern:proposal:prp_1" } });
    const v2 = (made as { version: ChangeVersion }).version;
    // A second proposal made against v1 cannot land on top of v2.
    expect(nextVersion([v1, v2], proposal({ id: "urn:admetos:govern:proposal:prp_2", to: H(3), replay: replay({ candidate: H(3) }) }), ada, NOW)).toMatchObject({ ok: false });
    expect(headOf([v2, v1])?.seq).toBe(2);
  });

  it("rolls back by restoring a version in the history, as a new version", () => {
    const v2: ChangeVersion = { ...v1, seq: 2, hash: H(2), parent: H(1) };
    const back = proposal({
      id: "urn:admetos:govern:proposal:prp_3",
      target: { kind: "policy", ref: "urn:admetos:govern:policy:pol_1", from: H(2) },
      to: H(1),
      reason: { kind: "rollback", restores: H(1) },
      proposer: ada,
      replay: replay({ candidate: H(1), current: H(2), stricter: 0, looser: 3, transitions: { "require_approval>allow": 3 } }),
    });
    const made = nextVersion([v1, v2], back, ada, NOW);
    expect(made).toMatchObject({ ok: true, version: { seq: 3, hash: H(1), parent: H(2), restores: H(1) } });
    const unknown = proposal({ ...back, id: "urn:admetos:govern:proposal:prp_4", to: H(9), reason: { kind: "rollback", restores: H(9) }, replay: replay({ candidate: H(9), current: H(2) }) });
    expect(nextVersion([v1, v2], unknown, ada, NOW)).toMatchObject({ ok: false, reason: expect.stringContaining("not in this target's history") });
    // What was in force before the first version (its parent) can be restored too.
    const first: ChangeVersion = { ...v1, parent: H(7) };
    const beforeAll = proposal({ ...back, id: "urn:admetos:govern:proposal:prp_5", target: { ...back.target, from: H(1) }, to: H(7), reason: { kind: "rollback", restores: H(7) }, replay: replay({ candidate: H(7), current: H(1) }) });
    expect(nextVersion([first], beforeAll, ada, NOW)).toMatchObject({ ok: true, version: { seq: 2, hash: H(7), parent: H(1), restores: H(7) } });
    // A person may accept their own rollback: it is an edit, replayed.
    expect(acceptanceProblems(back, ada, NOW)).toEqual([]);
  });

  it("keeps a strictly increasing chain whatever order proposals are accepted in", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(5), { minLength: 1, maxLength: 30 }), (picks) => {
        let history: ChangeVersion[] = [v1];
        let n = 100;
        for (const pick of picks) {
          // Some proposals are made against an old head: those must be refused.
          const from = history[Math.max(0, history.length - 1 - (pick % 2))]!.hash;
          const to = H(++n);
          const made = nextVersion(history, proposal({ id: `urn:admetos:govern:proposal:p${n}`, target: { kind: "policy", ref: v1.target.ref, from }, to, replay: replay({ candidate: to, current: from }) }), ada, NOW);
          if (made.ok) history = [...history, made.version];
        }
        return history.every((v, i) => i === 0 || (v.seq === history[i - 1]!.seq + 1 && v.parent === history[i - 1]!.hash));
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

describe("proposal events (ADR 0048)", () => {
  const event = (type: string, data: Record<string, unknown>, subject = "urn:admetos:govern:proposal:prp_1") => ({
    specversion: "1.0",
    id: "evt_00000001",
    source: "adm://govern",
    type,
    time: NOW,
    subject,
    orgid: "org_acme0001",
    actortype: "system",
    actorid: "govern",
    datacontenttype: "application/json",
    data,
  });

  it("accepts a well-formed offer and an acceptance with its version", () => {
    const p = proposal();
    expect(proposalEventProblems(event(proposalEventType("govern", "offered"), { proposal: p, object: { is: "work", title: "Hold a tool", state: "open" } }))).toEqual([]);
    const accepted = { ...p, state: "accepted", decidedAt: NOW, decidedBy: { kind: "person", id: "usr_ada" } };
    const version = { version: 1, target: { kind: "policy", ref: p.target.ref }, seq: 2, hash: p.to, parent: p.target.from, proposal: p.id, by: { kind: "person", id: "usr_ada" }, at: NOW };
    expect(proposalEventProblems(event(proposalEventType("govern", "accepted"), { proposal: accepted, version }))).toEqual([]);
  });

  it("refuses an acceptance a mandate could not make, and a version that is not the proposal's", () => {
    const p = proposal({ replay: replay({ stricter: 2, looser: 1 }) });
    const accepted = { ...p, state: "accepted", decidedAt: NOW, decidedBy: { kind: "agent", id: "agt_r", mandate: "mnd_00000000000000000000000000" } };
    const version = { version: 1, target: { kind: "policy", ref: p.target.ref }, seq: 2, hash: H(7), parent: p.target.from, proposal: p.id, by: accepted.decidedBy, at: NOW };
    const problems = proposalEventProblems(event(proposalEventType("govern", "accepted"), { proposal: accepted, version }));
    expect(problems.join("\n")).toMatch(/only a person/);
    expect(problems.join("\n")).toMatch(/not the one this proposal makes/);
    expect(proposalEventProblems(event(proposalEventType("govern", "offered"), { proposal: p }, "urn:admetos:govern:proposal:other"))[0]).toMatch(/subject/);
    expect(proposalEventProblems(event(proposalEventType("scalar", "offered"), { proposal: p }))).toContain("the proposal urn:admetos:govern:proposal:prp_1 is not scalar's");
  });
});
