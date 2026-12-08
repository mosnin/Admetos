import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  CORRECTION_KINDS,
  CORRECTION_WINDOW_DAYS,
  claimEventProblems,
  claimEventType,
  correctionClaim,
  correctionClaimId,
  correctionsInClaimEvent,
  isCorrectionClaim,
  memberUrn,
  personGrader,
  personGraderProblems,
  personGradersInClaimEvent,
  scoreOf,
  countOutcomes,
  type Correction,
} from "../src/index.js";

const SEED = 20261208;
const AGENT = "agt_corr0001abcd";
const base: Correction = {
  kind: "override",
  work: "urn:admetos:podium:decision:dec_01HZX",
  agent: AGENT,
  workAt: "2026-12-01T10:00:00.000Z",
  at: "2026-12-01T10:05:00.000Z",
  by: "usr_person01",
};

function graded(app: string, c: Correction) {
  const r = correctionClaim(app, c);
  if ("problems" in r) throw new Error(r.problems.join("; "));
  return {
    specversion: "1.0",
    id: "01JF0000000000000000000000",
    source: `adm://${app}`,
    type: claimEventType(app, "graded"),
    time: r.verdict.at,
    subject: r.claim.id,
    datacontenttype: "application/json",
    orgid: "org_test",
    actortype: "system",
    actorid: app,
    data: { claim: r.claim, verdict: r.verdict, object: { is: "claim", title: r.claim.statement, state: "graded", outcome: "refuted" }, links: [{ rel: "about", urn: c.work }] },
  };
}

describe("corrections (ADR 0056)", () => {
  it("publishes a refuted verdict by the person, on a claim made when the agent did the work", () => {
    const r = correctionClaim("podium", base);
    expect("problems" in r).toBe(false);
    if ("problems" in r) return;
    expect(r.claim.id).toBe("urn:admetos:podium:claim:correction.override.decision.dec_01HZX");
    expect(r.claim.madeAt).toBe(base.workAt);
    expect(Date.parse(r.claim.dueAt) - Date.parse(r.claim.madeAt)).toBe(CORRECTION_WINDOW_DAYS * 86_400_000);
    expect(r.verdict).toMatchObject({ outcome: "refuted", grader: { kind: "person", id: "usr_person01" }, observed: false });
    expect(isCorrectionClaim(r.claim.id)).toBe(true);
  });

  it("is one correction however often it is made: the id depends on the kind and the work only", () => {
    fc.assert(
      fc.property(fc.constantFrom(...CORRECTION_KINDS), fc.integer({ min: 0, max: 29 * 86_400_000 }), fc.stringMatching(/^usr_[A-Za-z0-9]{8,20}$/), (kind, later, by) => {
        const a = correctionClaim("operate", { ...base, kind, work: "urn:admetos:operate:task:k1", at: new Date(Date.parse(base.workAt) + later).toISOString(), by });
        const b = correctionClaim("operate", { ...base, kind, work: "urn:admetos:operate:task:k1" });
        return "claim" in a && "claim" in b && a.claim.id === b.claim.id && a.claim.id === correctionClaimId(kind, "urn:admetos:operate:task:k1");
      }),
      { seed: SEED },
    );
  });

  it("refuses another app's work, a correction before the work, and one after the window", () => {
    expect(correctionClaim("operate", base)).toEqual({ problems: [expect.stringContaining("is not operate's")] });
    expect(correctionClaim("podium", { ...base, at: "2026-12-01T09:00:00.000Z" })).toEqual({ problems: ["the correction is older than the work"] });
    expect(correctionClaim("podium", { ...base, at: "2027-01-01T10:00:00.000Z" })).toEqual({ problems: [`the correction is more than ${CORRECTION_WINDOW_DAYS} days after the work`] });
    expect(correctionClaim("podium", { ...base, capability: { app: "operate", tool: "update_task" } })).toEqual({ problems: ["the capability is a tool of another app"] });
    expect(correctionClaimId("override", `urn:admetos:podium:decision:${"x".repeat(120)}`)).toBeNull();
  });

  it("passes the claim rules and the correction rules as a claim.graded event", () => {
    for (const kind of CORRECTION_KINDS) {
      const e = graded("operate", { ...base, kind, work: "urn:admetos:operate:task:k1", capability: { app: "operate", tool: "update_task" } });
      expect(claimEventProblems(e)).toEqual([]);
      expect(correctionsInClaimEvent(e)).toEqual([]);
    }
  });

  it("says when a correction is published as anything but a person's refutation", () => {
    const e = graded("podium", base);
    const met = { ...e, data: { ...e.data, verdict: { ...e.data.verdict, outcome: "met" }, object: { ...e.data.object, outcome: "met" } } };
    expect(correctionsInClaimEvent(met)).toEqual(["a correction refutes"]);
    const made = { ...e, type: claimEventType("podium", "made"), data: { claim: e.data.claim } };
    expect(correctionsInClaimEvent(made)).toEqual(["a correction is published graded, never made"]);
    expect(correctionsInClaimEvent({ ...e, type: "com.admetos.podium.call.ended" })).toEqual([]);
  });

  it("weighs in a scorecard as a refutation: twice a miss", () => {
    expect(scoreOf(countOutcomes(["met", "met", "met", "refuted"])).rate).toBe(0.6);
  });
});

describe("person graders (ADR 0061)", () => {
  it("names a linked person by their Admetos subject, and an unlinked one by the product's own member URN", () => {
    expect(personGrader("pipes", "u1", "usr_lin00001")).toBe("usr_lin00001");
    expect(personGrader("pipes", "u1", null)).toBe("urn:admetos:pipes:member:u1");
    expect(personGrader("pipes", "u1")).toBe("urn:admetos:pipes:member:u1");
    // A stored value that is not a subject (another issuer's, an old external id) never stands in for one.
    expect(personGrader("operate", "user_2abc", "user_2abc")).toBe("urn:admetos:operate:member:user_2abc");
    expect(personGrader("pipes", "admetos|usr_lin00001", null)).toBeNull();
    expect(memberUrn("pipes", "x".repeat(200))).toBeNull();
  });

  it("accepts a subject or the app's own member URN, and nothing else", () => {
    expect(personGraderProblems("pipes", "usr_lin00001")).toEqual([]);
    expect(personGraderProblems("pipes", "urn:admetos:pipes:member:u1")).toEqual([]);
    for (const bad of ["urn:admetos:scalar:member:u1", "urn:admetos:pipes:contact:u1", "u1", "user_2abc", "ada@example.com", "usr_short"]) {
      expect(personGraderProblems("pipes", bad), bad).toHaveLength(1);
    }
  });

  it("an unlinked person's URN is valid for its own app only (property)", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9._~-]{1,100}$/), (local) => {
        const urn = personGrader("scalar", local, undefined);
        return urn !== null && personGraderProblems("scalar", urn).length === 0 && personGraderProblems("pipes", urn).length === 1;
      }),
      { seed: SEED },
    );
  });

  it("a correction is graded by a subject or the app's member URN", () => {
    expect(correctionClaim("podium", { ...base, by: "urn:admetos:podium:member:m1" })).not.toHaveProperty("problems");
    expect(correctionClaim("podium", { ...base, by: "m1" })).toEqual({ problems: [expect.stringContaining("neither an Admetos subject")] });
    expect(correctionClaim("podium", { ...base, by: "urn:admetos:operate:member:m1" })).toEqual({ problems: [expect.stringContaining("podium's own member URN")] });
  });

  it("checks the person grader of a claim.graded event, and nothing else", () => {
    const e = graded("podium", base);
    expect(personGradersInClaimEvent(e)).toEqual([]);
    const local = structuredClone(e);
    local.data.verdict.grader.id = "urn:admetos:podium:member:m1";
    expect(personGradersInClaimEvent(local)).toEqual([]);
    const foreign = structuredClone(e);
    foreign.data.verdict.grader.id = "urn:admetos:pipes:member:m1";
    expect(personGradersInClaimEvent(foreign)).toEqual([expect.stringContaining("podium's own member URN")]);
    const probe = structuredClone(e);
    probe.data.verdict.grader = { kind: "probe", id: "m1" } as never;
    expect(personGradersInClaimEvent(probe)).toEqual([]);
    expect(personGradersInClaimEvent({ ...foreign, type: claimEventType("podium", "made") })).toEqual([]);
  });
});
