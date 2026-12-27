import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AgentFitness, FITNESS_MIN_GRADED, correctionClaim } from "@admetos/contracts";
import { EVIDENCE_TYPES_SQL, MAX_EVIDENCE_ROWS, readAgentFitness, readFitnessRanking } from "../src/fitness.js";
import { testD1 } from "./d1.js";
import type { Reader } from "../src/audience.js";

/** A member of the workspace, in no team: reads every card no audience restricts. */
const MEMBER: Reader = { app: "accounts", principals: ["usr_member01"], teams: [] };

const ORG = "org_fitness1";
const OTHER = "org_fitness2";
const NOW = Date.UTC(2027, 0, 15, 12);
const DAY = 86_400_000;
const AGT = "agt_builder0001";
const GOV = `urn:admetos:govern:agent:${AGT}`;
const OPS = "urn:admetos:operate:agent:a1";
const TASK = "urn:admetos:operate:task:t1";

type Over = { org?: string; publisherOrg?: string; app?: string; at?: number };

function harness() {
  const { d1, raw } = testD1();
  let n = 0;
  const insert = raw.prepare(
    "INSERT INTO events (orgid, id, type, source, publisher_org, publisher_app, envelope, received_at, subject) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  function event(app: string, type: string, subject: string, data: unknown, o: Over = {}) {
    const org = o.org ?? ORG;
    const at = o.at ?? NOW - DAY;
    const id = `ev_${++n}`;
    const envelope = { specversion: "1.0", id, source: `adm://${app}`, type, time: new Date(at).toISOString(), subject, orgid: org, actortype: "system", actorid: app, data };
    insert.run(org, id, type, `adm://${app}`, o.publisherOrg ?? org, o.app ?? app, JSON.stringify(envelope), at, subject);
  }
  const claim = (id: string, agent: string, subject: string, made: number, extra: Record<string, unknown> = {}) => ({
    version: 1,
    id,
    subject,
    claimant: { kind: "agent", id: agent },
    delegation: [],
    statement: "The deck goes out by Friday",
    check: { kind: "probe", probe: "operate.outcome", version: "1" },
    madeAt: new Date(made).toISOString(),
    dueAt: new Date(made + 7 * DAY).toISOString(),
    ...extra,
  });
  /** A claim made, and graded when `outcome` is given, by Operate's probe. */
  /** `owner` owns the claim; `app` (as in `Over`) is who published it, the owner unless said. */
  function claimed(key: string, opts: { agent?: string; subject?: string; outcome?: string; capability?: { app: string; tool: string }; owner?: string } & Over = {}) {
    const app = opts.owner ?? "operate";
    const id = `urn:admetos:${app}:claim:${key}`;
    const at = opts.at ?? NOW - 2 * DAY;
    const c = claim(id, opts.agent ?? AGT, opts.subject ?? TASK, at, opts.capability ? { capability: opts.capability } : {});
    event(app, `com.admetos.${app}.claim.made`, id, { claim: c, object: { is: "claim", title: "x", state: "open" } }, { ...opts, at });
    if (opts.outcome) {
      const verdict = { version: 1, claim: id, outcome: opts.outcome, grader: { kind: "probe", id: "operate.outcome", version: "1" }, observed: 1, at: new Date(at + DAY / 2).toISOString() };
      event(app, `com.admetos.${app}.claim.graded`, id, { claim: c, verdict }, { ...opts, at: at + DAY / 2 });
    }
    return id;
  }
  function verified(run: string, about: string, passed: boolean, o: Over & { suite?: string } = {}) {
    event("poggle", `com.admetos.poggle.verification.${passed ? "passed" : "failed"}`, `urn:admetos:poggle:verification:${run}`, {
      subjectUrn: about,
      suite: o.suite ?? "deck-quality",
      verdict: passed ? "pass" : "fail",
      links: [{ rel: "about", urn: about }],
    }, o);
  }
  function billed(agent: string, kind: "usage" | "capture" | "reversal", amount: number, o: Over = {}) {
    const type = { usage: "com.admetos.billing.usage.recorded", capture: "com.admetos.billing.hold.captured", reversal: "com.admetos.billing.entry.reversed" }[kind];
    event("billing", type, `urn:admetos:billing:entry:${++n}`, { kind, agentId: agent, amountMicros: amount }, o);
  }
  const obj = raw.prepare("INSERT INTO objects (orgid, urn, app, is_kind, card, deleted, event_id, event_time, updated_at) VALUES (?, ?, ?, ?, ?, 0, 'e', ?, 0)");
  const card = (urn: string, c: Record<string, unknown>, org = ORG) => obj.run(org, urn, urn.split(":")[2]!, c.is as string, JSON.stringify(c), NOW - DAY);
  const link = raw.prepare("INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time) VALUES (?, ?, ?, ?, 'e', 0)");
  const sameAs = (a: string, b: string, org = ORG) => link.run(org, a, "same_as", b);
  return { d1, raw, event, claimed, verified, billed, card, sameAs };
}

/** Operate's agent, linked to its Govern record, with a card reporting this month's spend. */
function agent(h: ReturnType<typeof harness>) {
  h.card(OPS, { is: "agent", title: "Deck builder", spend: { period: "2027-01", micros: 4_000_000, currency: "USD" } });
  h.sameAs(OPS, GOV);
}

let junk = 0;

describe("the fitness ledger (ADR 0068)", () => {
  it("counts an agent's claims, verdicts, verifications and spend, under any of its names", async () => {
    const h = harness();
    agent(h);
    for (let i = 0; i < 9; i++) h.claimed(`m${i}`, { outcome: "met", capability: { app: "operate", tool: "update_task" } });
    h.claimed("missed", { outcome: "missed" });
    h.claimed("refuted", { outcome: "refuted" });
    h.claimed("unevaluable", { outcome: "unevaluable" });
    h.claimed("open");
    h.verified("v1", TASK, true); // about a record it claimed
    h.verified("v2", OPS, false, { suite: "release" }); // about the agent itself
    h.verified("v3", "urn:admetos:operate:task:someone-elses", true); // nothing to do with it
    h.billed(AGT, "usage", -3_000_000);
    h.billed(AGT, "capture", -2_000_000);
    h.billed(AGT, "reversal", 1_000_000);
    h.billed("agt_someoneelse1", "usage", -9_000_000);

    const viaOperate = await readAgentFitness(h.d1, ORG, OPS, 30, NOW, MEMBER);
    const viaGovern = await readAgentFitness(h.d1, ORG, GOV, 30, NOW, MEMBER);
    expect(viaGovern).toEqual(viaOperate);
    const f = AgentFitness.parse(viaOperate);
    expect(f).toMatchObject({
      id: GOV,
      title: "Deck builder",
      urns: [GOV, OPS],
      agentIds: [AGT],
      claims: { made: 13, open: 1, counts: { met: 9, missed: 1, refuted: 1, unevaluable: 1 } },
      verification: { passed: 1, failed: 1 },
      spend: { window: { currency: "USD", micros: 4_000_000 }, month: { period: "2027-01", amounts: [{ currency: "USD", micros: 4_000_000 }] } },
      suites: [{ suite: "deck-quality", passed: 1, failed: 0 }, { suite: "release", passed: 0, failed: 1 }],
      truncated: false,
    });
    // Calibration is the claims' score: 9 / (9 + 1 + 2).
    expect(f.calibration).toMatchObject({ graded: 11, trials: 12, rate: 0.75 });
    // Fitness folds the gates in: 10 met against 1 missed, 1 failed and a refuted counted twice.
    expect(f.fitness.evidence).toMatchObject({ graded: 13, trials: 14 });
    expect(f.fitness.state).toBe("scored");
    expect(f.fitness.score).toBe(f.fitness.evidence.lower);
    expect(f.costPerHeld).toBe(400_000); // 4.00 USD over 10 held outcomes
    expect(f.niches.map((n) => [n.capability, n.made, n.counts.met])).toEqual([["operate", 4, 0], ["operate_update_task", 9, 9]]);
  });

  it("takes only evidence the publisher may give", async () => {
    const h = harness();
    agent(h);
    h.claimed("real", { outcome: "met" });
    // Operate's claim published by Scalar, and one published into this org under another org's consent.
    h.claimed("forged", { outcome: "met", app: "scalar" });
    h.claimed("consented", { outcome: "met", publisherOrg: OTHER });
    // The claimant grading its own claim.
    const own = "urn:admetos:operate:claim:self";
    const c = { version: 1, id: own, subject: TASK, claimant: { kind: "agent", id: AGT }, delegation: [], statement: "s", check: { kind: "attest", attester: { kind: "agent", role: "reviewer" } }, madeAt: new Date(NOW - 2 * DAY).toISOString(), dueAt: new Date(NOW).toISOString() };
    h.event("operate", "com.admetos.operate.claim.graded", own, { claim: c, verdict: { version: 1, claim: own, outcome: "met", grader: { kind: "agent", id: AGT }, evidence: [{ urn: TASK }], at: new Date(NOW - DAY).toISOString() } });
    // A claim that does not parse.
    h.event("operate", "com.admetos.operate.claim.made", "urn:admetos:operate:claim:broken", { claim: { id: "urn:admetos:operate:claim:broken" } });
    // Billing lines from a product that is not billing, or from another org; a verification Scalar says it ran.
    h.billed(AGT, "usage", -5_000_000, { app: "scalar" });
    h.billed(AGT, "usage", -5_000_000, { publisherOrg: OTHER });
    h.verified("vx", TASK, false, { app: "scalar" });
    // Links that are not link objects, with no subjectUrn: ignored rather than breaking the read.
    for (const links of [["not-a-link"], [1, null, true], { rel: "about", urn: TASK }, "about"]) {
      h.event("poggle", "com.admetos.poggle.verification.failed", `urn:admetos:poggle:verification:junk${++junk}`, { links });
    }

    const f = (await readAgentFitness(h.d1, ORG, OPS, 30, NOW, MEMBER))!;
    expect(f.claims).toEqual({ made: 1, open: 0, counts: { met: 1, missed: 0, refuted: 0, unevaluable: 0 } });
    expect(f.spend.window.micros).toBe(0);
    expect(f.verification).toMatchObject({ passed: 0, failed: 0 });
  });

  it("counts the latest verdict once, and only what falls in the window", async () => {
    const h = harness();
    agent(h);
    const id = h.claimed("twice", { outcome: "met" });
    // The probe grades it again later: the latest verdict is the one that counts.
    const c = JSON.parse(h.raw.prepare("SELECT json_extract(envelope, '$.data.claim') AS c FROM events WHERE subject = ? LIMIT 1").get(id)!.c as string);
    h.event("operate", "com.admetos.operate.claim.graded", id, { claim: c, verdict: { version: 1, claim: id, outcome: "refuted", grader: { kind: "probe", id: "operate.outcome", version: "2" }, observed: 0, at: new Date(NOW - DAY / 4).toISOString() } }, { at: NOW - DAY / 4 });
    // A person reverting the agent's change is a refuted claim of its own (ADR 0056), counted like any other.
    const corrected = correctionClaim("operate", { kind: "revert", work: TASK, agent: AGT, workAt: new Date(NOW - 3 * DAY).toISOString(), at: new Date(NOW - DAY).toISOString(), by: "usr_ada00001" });
    if (!("claim" in corrected)) throw new Error(corrected.problems.join("; "));
    h.event("operate", "com.admetos.operate.claim.graded", corrected.claim.id, { claim: corrected.claim, verdict: corrected.verdict });
    h.claimed("old", { outcome: "met", at: NOW - 40 * DAY });
    h.billed(AGT, "usage", -1_000_000, { at: NOW - 40 * DAY });

    const f = (await readAgentFitness(h.d1, ORG, GOV, 30, NOW, MEMBER))!;
    expect(f.claims).toEqual({ made: 1, open: 0, counts: { met: 0, missed: 0, refuted: 2, unevaluable: 0 } });
    expect(f.spend.window.micros).toBe(0);
    expect(f.fitness).toMatchObject({ score: 0, state: "insufficient" });
    const wide = (await readAgentFitness(h.d1, ORG, GOV, 90, NOW, MEMBER))!;
    expect(wide.claims.counts).toMatchObject({ met: 1, refuted: 2 });
    expect(wide.spend.window.micros).toBe(1_000_000);
    expect(wide.window).toEqual({ from: new Date(NOW - 90 * DAY).toISOString(), to: new Date(NOW).toISOString() });
  });

  it("is not about anything that is not an agent, and never crosses orgs", async () => {
    const h = harness();
    agent(h);
    h.claimed("a", { outcome: "met" });
    h.card(TASK, { is: "work", title: "Send the deck", state: "open" });
    expect(await readAgentFitness(h.d1, ORG, TASK, 30, NOW, MEMBER)).toBeNull();
    expect(await readAgentFitness(h.d1, ORG, "urn:admetos:operate:agent:unknown", 30, NOW, MEMBER)).toBeNull();
    // Globex knows the same Govern agent id but none of Acme's evidence.
    const g = (await readAgentFitness(h.d1, OTHER, GOV, 30, NOW, MEMBER))!;
    expect(g.claims.made).toBe(0);
    expect((await readFitnessRanking(h.d1, OTHER, 30, 25, NOW, MEMBER)).agents).toEqual([]);
  });

  it("ranks agents with evidence: scored first, then score, then cost per held outcome", async () => {
    const h = harness();
    agent(h);
    const strong = "agt_strong00001";
    const cheap = "agt_cheap000001";
    const fresh = "agt_fresh000001";
    for (let i = 0; i < 30; i++) h.claimed(`s${i}`, { agent: strong, outcome: "met" });
    for (let i = 0; i < 30; i++) h.claimed(`c${i}`, { agent: cheap, outcome: "met" });
    for (let i = 0; i < 12; i++) h.claimed(`b${i}`, { outcome: i < 6 ? "met" : "missed" });
    h.claimed("f1", { agent: fresh, outcome: "met" });
    h.billed(strong, "usage", -9_000_000);
    h.billed(cheap, "usage", -3_000_000);

    const { agents, truncated } = await readFitnessRanking(h.d1, ORG, 30, 25, NOW, MEMBER);
    expect(truncated).toBe(false);
    expect(agents.map((a) => a.id)).toEqual([`urn:admetos:govern:agent:${cheap}`, `urn:admetos:govern:agent:${strong}`, GOV, `urn:admetos:govern:agent:${fresh}`]);
    // Operate's record and Govern's id are one agent in the list too.
    expect(agents[2]).toMatchObject({ title: "Deck builder", urns: [GOV, OPS] });
    expect(agents[3]!.fitness.state).toBe("insufficient");
    expect(agents[0]!.fitness.evidence.graded).toBeGreaterThanOrEqual(FITNESS_MIN_GRADED);
    expect((await readFitnessRanking(h.d1, ORG, 30, 2, NOW, MEMBER)).agents).toHaveLength(2);
  });

  it("ranks two visible agents separately when the only link passes through a restricted record", async () => {
    const h = harness();
    const second = "agt_scheduler0001";
    const other = "urn:admetos:govern:agent:" + second;
    const bridge = "urn:admetos:operate:agent:bridge";
    for (const urn of [GOV, other, bridge]) h.card(urn, { is: "agent", title: "Agent" });
    h.raw.prepare("UPDATE objects SET audience = ? WHERE orgid = ? AND urn = ?")
      .run(JSON.stringify({ principals: ["usr_owner01"] }), ORG, bridge);
    h.sameAs(GOV, bridge);
    h.sameAs(bridge, other);
    h.claimed("first", { outcome: "met" });
    h.claimed("second", { outcome: "missed", agent: second });
    const ranked = await readFitnessRanking(h.d1, ORG, 30, 25, NOW, MEMBER);
    expect(ranked.agents.map(a => a.id).sort()).toEqual([GOV, other]);
    for (const item of ranked.agents) {
      expect(item.urns).toEqual([item.id]);
      expect(item.claims.made).toBe(1);
      expect(await readAgentFitness(h.d1, ORG, item.id, 30, NOW, MEMBER)).toEqual(item);
    }
    const owner = { ...MEMBER, principals: ["usr_owner01"] };
    const grouped = await readFitnessRanking(h.d1, ORG, 30, 25, NOW, owner);
    expect(grouped.agents).toHaveLength(1);
    expect(grouped.agents[0]).toMatchObject({ id: GOV, urns: [GOV, other, bridge], claims: { made: 2 } });
    expect(await readAgentFitness(h.d1, ORG, other, 30, NOW, owner)).toEqual(grouped.agents[0]);
  });

  it("stays within D1's 100 parameters a query, with hundreds of agents and subjects", async () => {
    const h = harness();
    for (let i = 0; i < 150; i++) {
      const id = `agt_many${String(i).padStart(8, "0")}`;
      h.card(`urn:admetos:operate:agent:m${i}`, { is: "agent", title: `Agent ${i}` });
      h.sameAs(`urn:admetos:operate:agent:m${i}`, `urn:admetos:govern:agent:${id}`);
      h.claimed(`k${i}`, { agent: id, outcome: "met", subject: `urn:admetos:operate:task:t${i}` });
    }
    for (let i = 0; i < 150; i++) h.claimed(`mine${i}`, { outcome: "met", subject: `urn:admetos:operate:task:mine${i}` });
    agent(h);
    for (let i = 0; i < 150; i++) h.verified(`r${i}`, `urn:admetos:operate:task:mine${i}`, true);

    const ranked = await readFitnessRanking(h.d1, ORG, 30, 100, NOW, MEMBER);
    expect(ranked.agents).toHaveLength(100);
    expect(ranked.agents[0]).toMatchObject({ id: GOV, claims: { made: 150 }, verification: { passed: 150 } });
    expect(ranked.agents.slice(1).every((a) => a.title?.startsWith("Agent "))).toBe(true);
    const one = (await readAgentFitness(h.d1, ORG, OPS, 30, NOW, MEMBER))!;
    expect(one.verification.passed).toBe(150);
  });

  it("reads a bounded number of rows, and says when it cut", async () => {
    const h = harness();
    agent(h);
    for (let i = 0; i <= MAX_EVIDENCE_ROWS; i++) h.billed(AGT, "usage", -1, { at: NOW - DAY + i });
    const f = (await readAgentFitness(h.d1, ORG, GOV, 30, NOW, MEMBER))!;
    expect(f.truncated).toBe(true);
    expect(f.spend.window.micros).toBe(MAX_EVIDENCE_ROWS);
  });

  it("reads evidence through the partial index the migration builds", () => {
    const h = harness();
    const migration = readFileSync(new URL("../migrations/0011_fitness_evidence.sql", import.meta.url), "utf8");
    expect(migration).toContain(`WHERE ${EVIDENCE_TYPES_SQL};`);
    const plan = h.raw
      .prepare(`EXPLAIN QUERY PLAN SELECT seq FROM events WHERE orgid = ?1 AND received_at >= ?2 AND received_at <= ?3 AND ${EVIDENCE_TYPES_SQL} AND publisher_org = ?1 ORDER BY received_at DESC LIMIT 10`)
      .all("o", 0, 1) as { detail: string }[];
    expect(plan.map((p) => p.detail).join(" ")).toContain("events_evidence");
  });
});
