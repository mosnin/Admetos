import { describe, expect, it } from "vitest";
import {
  AppManifest,
  Claim,
  ClaimUrn,
  ObjectCard,
  UNIVERSAL_KINDS,
  Verdict,
  capabilityKey,
  claimEventProblems,
  claimEventType,
  inAnotherRole,
  isClaimableWork,
  manifestProblems,
  parseClaimEventType,
  unclaimedShare,
  verdictProblems,
} from "../src/index.js";

const CLAIM = "urn:admetos:operate:claim:c_1";
const TASK = "urn:admetos:operate:task:t_1";

const claim = Claim.parse({
  version: 1,
  id: CLAIM,
  subject: TASK,
  claimant: { kind: "agent", id: "agt_builder01", version: "2026-12-01" },
  delegation: [{ kind: "person", id: "usr_ada00001" }, { kind: "client", id: "mcp_client_1" }],
  statement: "Fewer than five overdue tasks in this project in two weeks",
  check: { kind: "measure", query: "overdue_open", direction: "at_most", threshold: 5, baseline: 12 },
  madeAt: "2026-12-01T09:00:00Z",
  dueAt: "2026-12-15T09:00:00Z",
});

function verdict(over: Record<string, unknown> = {}) {
  return Verdict.parse({ version: 1, claim: CLAIM, outcome: "met", grader: { kind: "probe", id: "operate.calibration", version: "3" }, observed: 4, at: "2026-12-15T09:05:00Z", ...over });
}

describe("claims", () => {
  it("are their own kind, named urn:admetos:<app>:claim:<id>", () => {
    expect(UNIVERSAL_KINDS).toContain("claim");
    expect(ClaimUrn.safeParse(CLAIM).success).toBe(true);
    expect(ClaimUrn.safeParse(TASK).success).toBe(false);
    expect(claim.delegation).toHaveLength(2);
  });

  it("are made by an agent only: people are never graded", () => {
    expect(Claim.safeParse({ ...claim, claimant: { kind: "person", id: "usr_ada00001" } }).success).toBe(false);
  });

  it("always say how they will be graded", () => {
    const check = (c: unknown) => Claim.safeParse({ ...claim, check: c }).success;
    expect(check(undefined)).toBe(false);
    expect(check({ kind: "none" })).toBe(false);
    expect(check({ kind: "measure", query: "q", direction: "down", baseline: 3 })).toBe(true);
    expect(check({ kind: "measure", query: "q", direction: "down", threshold: 2, baseline: 3 })).toBe(false);
    expect(check({ kind: "measure", query: "q", direction: "at_least", baseline: 3 })).toBe(false);
    expect(check({ kind: "measure", query: "q", direction: "up" })).toBe(false);
    expect(check({ kind: "probe", probe: "scalar.email-verify", version: "1" })).toBe(true);
    expect(check({ kind: "attest", attester: { kind: "person", role: "owner" } })).toBe(true);
    expect(check({ kind: "attest", attester: { kind: "person" } })).toBe(false);
    expect(check({ kind: "measure", query: "select * from tasks", direction: "down", baseline: 1 })).toBe(false);
  });

  it("are about another record, with a horizon of at most a year", () => {
    expect(Claim.safeParse({ ...claim, subject: CLAIM }).success).toBe(false);
    expect(Claim.safeParse({ ...claim, dueAt: claim.madeAt }).success).toBe(false);
    expect(Claim.safeParse({ ...claim, dueAt: "2028-01-01T00:00:00Z" }).success).toBe(false);
    expect(Claim.safeParse({ ...claim, statement: "x".repeat(201) }).success).toBe(false);
  });
});

describe("verdicts", () => {
  it("show what they saw, unless the check could not run", () => {
    expect(Verdict.safeParse({ ...verdict(), observed: undefined }).success).toBe(false);
    expect(Verdict.safeParse({ ...verdict(), observed: undefined, evidence: [{ urn: TASK }] }).success).toBe(true);
    expect(Verdict.safeParse({ ...verdict(), outcome: "unevaluable", observed: undefined }).success).toBe(true);
    expect(Verdict.safeParse({ ...verdict(), outcome: "passed" }).success).toBe(false);
  });

  it("settle a measure claim through the app's measurement or a person", () => {
    expect(verdictProblems(claim, verdict())).toEqual([]);
    expect(verdictProblems(claim, verdict({ grader: { kind: "person", id: "usr_lin00001" } }))).toEqual([]);
    expect(verdictProblems(claim, verdict({ grader: { kind: "agent", id: "agt_reviewer1" } }))).toEqual(["a measure claim is graded by the owning app's measurement or a person"]);
  });

  it("are never given by the claimant or by anyone it acted for", () => {
    const self = Claim.parse({ ...claim, check: { kind: "attest", attester: { kind: "agent", role: "reviewer" } } });
    expect(verdictProblems(self, verdict({ grader: { kind: "agent", id: "agt_builder01" } }))).toEqual(["the claimant grades its own claim"]);
    expect(verdictProblems(claim, verdict({ grader: { kind: "person", id: "usr_ada00001" } }))).toEqual(["the grader is in the chain the claimant acted for"]);
    // A client hop is software, not a party to the work.
    expect(verdictProblems(Claim.parse({ ...claim, check: { kind: "probe", probe: "mcp_client_1", version: "1" } }), verdict({ grader: { kind: "probe", id: "mcp_client_1" } }))).toEqual([]);
  });

  it("hold a probe claim to its probe and an attestation to its attester", () => {
    const probe = Claim.parse({ ...claim, check: { kind: "probe", probe: "scalar.email-verify", version: "1" } });
    expect(verdictProblems(probe, verdict({ grader: { kind: "probe", id: "scalar.email-verify" } }))).toEqual([]);
    expect(verdictProblems(probe, verdict({ grader: { kind: "probe", id: "other" } }))).toEqual(["a probe claim is graded by its probe scalar.email-verify"]);
    const attest = Claim.parse({ ...claim, check: { kind: "attest", attester: { kind: "counterparty", id: "org_buyer001" } } });
    expect(verdictProblems(attest, verdict({ grader: { kind: "counterparty", id: "org_buyer001" } }))).toEqual([]);
    expect(verdictProblems(attest, verdict({ grader: { kind: "counterparty", id: "org_other001" } }))).toEqual(["an attest claim is graded by org_buyer001"]);
    expect(verdictProblems(attest, verdict({ grader: { kind: "person", id: "usr_lin00001" } }))).toEqual(["an attest claim is graded by a counterparty"]);
    const byAgent = Claim.parse({ ...claim, check: { kind: "attest", attester: { kind: "agent", role: "reviewer" } } });
    expect(verdictProblems(byAgent, verdict({ grader: { kind: "person", id: "usr_lin00001" } }))).toEqual([]);
  });

  it("belong to their claim and come after it", () => {
    expect(verdictProblems(claim, verdict({ claim: "urn:admetos:operate:claim:c_2" }))).toEqual([`verdict is for urn:admetos:operate:claim:c_2, not ${CLAIM}`]);
    expect(verdictProblems(claim, verdict({ at: "2026-11-30T00:00:00Z" }))).toEqual(["verdict is older than the claim"]);
  });
});

describe("the claim card", () => {
  it("carries an outcome once graded, and only then", () => {
    expect(ObjectCard.safeParse({ is: "claim", title: claim.statement, state: "open", due: claim.dueAt }).success).toBe(true);
    expect(ObjectCard.safeParse({ is: "claim", title: claim.statement, state: "graded", outcome: "missed" }).success).toBe(true);
    expect(ObjectCard.safeParse({ is: "claim", title: claim.statement, state: "graded" }).success).toBe(false);
    expect(ObjectCard.safeParse({ is: "claim", title: claim.statement, state: "open", outcome: "met" }).success).toBe(false);
  });
});

describe("claim events", () => {
  const made = {
    specversion: "1.0",
    id: "evt_claim_made_1",
    source: "adm://operate",
    type: claimEventType("operate", "made"),
    time: "2026-12-01T09:00:01Z",
    subject: CLAIM,
    orgid: "org_acme0001",
    actortype: "agent",
    actorid: "agt_builder01",
    data: { claim, object: { is: "claim", title: claim.statement, state: "open", due: claim.dueAt }, links: [{ rel: "about", urn: TASK, is: "work" }] },
  };
  const graded = {
    ...made,
    id: "evt_claim_graded_1",
    type: claimEventType("operate", "graded"),
    actortype: "system",
    actorid: "operate",
    data: { claim, verdict: verdict(), object: { is: "claim", title: claim.statement, state: "graded", outcome: "met" } },
  };

  it("are named com.admetos.<app>.claim.made and .claim.graded", () => {
    expect(made.type).toBe("com.admetos.operate.claim.made");
    expect(parseClaimEventType("com.admetos.operate.claim.graded")).toEqual({ app: "operate", verb: "graded" });
    expect(parseClaimEventType("com.admetos.operate.task.created")).toBeNull();
  });

  it("validate when the subject, the namespace, the card and the verdict agree", () => {
    expect(claimEventProblems(made)).toEqual([]);
    expect(claimEventProblems(graded)).toEqual([]);
  });

  it("refuse what does not", () => {
    expect(claimEventProblems({ ...made, type: "com.admetos.operate.task.created" })).toEqual(["com.admetos.operate.task.created is not a claim event"]);
    expect(claimEventProblems({ ...made, subject: TASK })).toEqual([`subject is ${TASK}, not the claim's URN ${CLAIM}`]);
    expect(claimEventProblems({ ...made, source: "adm://scalar", type: claimEventType("scalar", "made") })).toEqual([`the claim ${CLAIM} is not scalar's`]);
    expect(claimEventProblems({ ...made, data: { ...made.data, object: { is: "work", title: "t", state: "open" } } })).toEqual(["data.object is a work card, not a claim"]);
    expect(claimEventProblems({ ...graded, data: { ...graded.data, object: { ...graded.data.object, outcome: "refuted" } } })).toEqual(["the card's outcome is not the verdict's"]);
    expect(claimEventProblems({ ...graded, data: { ...graded.data, verdict: verdict({ grader: { kind: "person", id: "usr_ada00001" } }) } })).toEqual(["the grader is in the chain the claimant acted for"]);
    expect(claimEventProblems({ ...graded, data: { claim } })[0]).toMatch(/^data is not a claim.graded payload/);
    expect(claimEventProblems({ nope: true })).toEqual(["not a valid event envelope"]);
  });
});

describe("claims in the manifest", () => {
  const base = {
    manifestVersion: 1,
    id: "operate",
    name: "Operate",
    description: "Work",
    homepage: "https://operate.example.com",
    publisher: { name: "Operate", url: "https://operate.example.com" },
    auth: { redirectUris: ["https://operate.example.com/cb"], scopes: ["openid", "events:publish"] },
  };
  const claimKind = { kind: "claim", is: "claim", url: "https://operate.example.com/claims/{id}" };
  const publishes = [{ type: "com.admetos.operate.claim.made" }, { type: "com.admetos.operate.claim.graded" }];

  it("publish claim events only with the claim kind declared", () => {
    expect(manifestProblems(AppManifest.parse({ ...base, objects: [claimKind], events: { publishes } }))).toEqual([]);
    expect(manifestProblems(AppManifest.parse({ ...base, events: { publishes } }))).toEqual([
      "publishes com.admetos.operate.claim.made, com.admetos.operate.claim.graded without declaring the object kind claim",
    ]);
  });

  it("keep the noun claim for the kind claim, both ways", () => {
    const other = AppManifest.parse({ ...base, objects: [{ ...claimKind, kind: "bet" }] });
    expect(manifestProblems(other)).toEqual(["objects.bet: the noun claim is a claim, and only it"]);
    const wrong = AppManifest.parse({ ...base, objects: [{ ...claimKind, is: "document" }] });
    expect(manifestProblems(wrong)).toEqual(["objects.claim: the noun claim is a claim, and only it"]);
  });
});

describe("the capability a claim is about", () => {
  it("is a tool of the app that owns the claim", () => {
    const withTool = Claim.parse({ ...claim, capability: { app: "operate", tool: "complete_task" } });
    expect(capabilityKey(withTool.capability!)).toBe("operate_complete_task");
    expect(Claim.safeParse({ ...claim, capability: { app: "scalar", tool: "send_email" } }).success).toBe(false);
    expect(Claim.safeParse({ ...claim, capability: { app: "operate", tool: "two words" } }).success).toBe(false);
  });
});

describe("an agent in another role", () => {
  const attested = Claim.parse({ ...claim, claimant: { ...claim.claimant, agentType: "autonomous" }, check: { kind: "attest", attester: { kind: "agent", role: "reviewer" } } });
  const byAgent = (agentType?: string, id = "agt_reviewer1") => verdict({ grader: { kind: "agent", id, ...(agentType ? { agentType } : {}) }, observed: true });

  it("is a distinct agent whose known type differs from the claimant's", () => {
    expect(inAnotherRole({ id: "agt_a", agentType: "autonomous" }, { id: "agt_b", agentType: "copilot" })).toBe(true);
    expect(inAnotherRole({ id: "agt_a", agentType: "autonomous" }, { id: "agt_b", agentType: "autonomous" })).toBe(false);
    expect(inAnotherRole({ id: "agt_a", agentType: "autonomous" }, { id: "agt_a", agentType: "copilot" })).toBe(false);
    expect(inAnotherRole({ id: "agt_a" }, { id: "agt_b", agentType: "copilot" })).toBeNull();
  });

  it("may grade an attestation; an agent of the claimant's own type may not", () => {
    expect(verdictProblems(attested, byAgent("workflow"))).toEqual([]);
    expect(verdictProblems(attested, byAgent("autonomous"))).toEqual(["the grader is an agent in the claimant's own role (autonomous)"]);
    // Not said on the event: the reader with the registry (Govern) decides.
    expect(verdictProblems(attested, byAgent())).toEqual([]);
  });

  it("is a type only an agent grader carries", () => {
    expect(Verdict.safeParse({ ...verdict(), grader: { kind: "person", id: "usr_x", agentType: "copilot" } }).success).toBe(false);
  });
});

describe("agent work, for the unclaimed share", () => {
  const work = (kind: "agent" | "person", effect: "read" | "write" | "external", decision: "allow" | "deny" | "require_approval") => isClaimableWork({ principal: { kind }, action: { effect }, decision });

  it("is an allowed decision for an agent that does more than read", () => {
    expect(work("agent", "write", "allow")).toBe(true);
    expect(work("agent", "external", "allow")).toBe(true);
    expect(work("agent", "read", "allow")).toBe(false);
    expect(work("agent", "write", "deny")).toBe(false);
    expect(work("agent", "write", "require_approval")).toBe(false);
    expect(work("person", "write", "allow")).toBe(false);
  });

  it("is unclaimed when no claim names its receipt", () => {
    expect(unclaimedShare(0, 0)).toBeNull();
    expect(unclaimedShare(4, 1)).toBe(0.75);
    expect(unclaimedShare(3, 5)).toBe(0);
    expect(unclaimedShare(3, 1)).toBe(0.667);
  });
});
