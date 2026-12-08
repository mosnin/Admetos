import { describe, expect, it } from "vitest";
import { ChangeProposal, Claim, claimEventType, proposalEventType, Verdict } from "@admetos/contracts";
import { LINKED_SUBJECT, runConformance, touchesRuntime, type CheckResult } from "../src/index.js";
import { deskApp } from "./fake-product.js";

const result = (results: CheckResult[], id: string) => results.find((r) => r.id === id);

describe("policy.environment-declared", () => {
  it("reads a tool's name word by word", () => {
    for (const name of ["deploy", "deploy_service", "symbolic.migrations.run", "symbolic.migration-twin.start_run", "rollbackRelease", "scale-cluster", "promote_to_production"]) expect(touchesRuntime(name)).toBe(true);
    for (const name of ["release_task", "provision_agent", "redeployed", "deployer_notes", "migrator", "list_runs", "productions"]) expect(touchesRuntime(name)).toBe(false);
  });

  it("fails a write that acts on a runtime without an environment, from the manifest alone", async () => {
    const m = deskApp().manifest;
    const tools = [
      { name: "deploy_service", effect: "destructive" },
      { name: "list_deployments", effect: "read" },
      { name: "rollback", effect: "write", environment: "production" },
      { name: "migrate_db", effect: "write", environment: { argument: "env" } },
    ];
    const { results } = await runConformance({ manifest: { ...m, mcp: { ...m.mcp, tools } } });
    expect(result(results, "policy.environment-declared")).toEqual({ id: "policy.environment-declared", ok: false, detail: "act on a deployed runtime but declare no environment: deploy_service" });
  });

  it("does not apply without mcp", async () => {
    const { mcp: _mcp, ...m } = deskApp().manifest;
    const { results } = await runConformance({ manifest: m, notApplicable: {} });
    expect(result(results, "policy.environment-declared")).toEqual({ id: "policy.environment-declared", ok: true, notApplicable: "the manifest declares no mcp" });
  });
});

describe("policy.declarations-match-tools", () => {
  it("names the argument a declaration reads and the tool does not take", async () => {
    const { results } = await runConformance(deskApp({ factOnMissingArgument: true, inverseWrongParameter: true, countFromString: true }));
    expect(result(results, "policy.declarations-match-tools")?.detail).toBe(
      [
        "close_ticket.facts.reason: why is not an argument of close_ticket",
        "close_ticket.compensation: id is not an argument of reopen_ticket",
        "migrate_tickets.cardinality.records: label is string, not an array or an integer",
      ].join("; "),
    );
  });

  it("names a fact read from an argument that can never hold its type", async () => {
    const { results } = await runConformance(deskApp({ factWrongType: true }));
    expect(result(results, "policy.declarations-match-tools")?.detail).toBe("migrate_tickets.facts.batch: tickets is array, not an integer");
  });

  it("is required once a declaration reads arguments, and not applicable before", async () => {
    const app = deskApp();
    const { results } = await runConformance({ manifest: app.manifest });
    expect(result(results, "policy.declarations-match-tools")?.detail).toBe("manifest declares tools that read arguments but no mcpTools adapter was supplied");
    const plain = { ...app.manifest, mcp: { ...app.manifest.mcp, tools: [{ name: "list_tickets", effect: "read" }] } };
    const { results: n } = await runConformance({ manifest: plain, notApplicable: {} });
    expect(result(n, "policy.declarations-match-tools")).toMatchObject({ ok: true, notApplicable: "no declaration in mcp.tools reads an argument or names another tool" });
  });

  it("fails a declaration whose tool is not listed", async () => {
    const app = deskApp();
    const { results } = await runConformance({ manifest: app.manifest, mcpTools: async () => ({ tools: [{ name: "list_tickets" }] }), notApplicable: {} });
    expect(result(results, "policy.declarations-match-tools")?.detail).toMatch(/^close_ticket: reads arguments but tools\/list does not list it/);
  });
});

describe("claims.events-valid", () => {
  const manifest = {
    manifestVersion: 1,
    id: "desk",
    name: "Desk",
    description: "Tickets.",
    homepage: "https://desk.example",
    publisher: { name: "Desk Co", url: "https://desk.example" },
    auth: { redirectUris: ["https://desk.example/cb"], scopes: ["openid", "events:publish"] },
    objects: [
      { kind: "ticket", is: "work", url: "https://desk.example/t/{id}" },
      { kind: "claim", is: "claim", url: "https://desk.example/claims/{id}" },
    ],
    events: { publishes: [{ type: claimEventType("desk", "made") }, { type: claimEventType("desk", "graded") }] },
  };
  const claim = Claim.parse({
    version: 1,
    id: "urn:admetos:desk:claim:c1",
    subject: "urn:admetos:desk:ticket:t1",
    claimant: { kind: "agent", id: "agt_triage001" },
    statement: "The duplicate is closed and stays closed for a week",
    check: { kind: "probe", probe: "desk.still-closed", version: "1" },
    madeAt: "2026-12-01T00:00:00Z",
    dueAt: "2026-12-08T00:00:00Z",
  });
  const envelope = { specversion: "1.0", source: "adm://desk", time: "2026-12-01T00:00:01Z", subject: claim.id, orgid: "org_acme0001" };
  const made = { ...envelope, id: "evt_claim_made", type: claimEventType("desk", "made"), actortype: "agent", actorid: "agt_triage001", data: { claim, object: { is: "claim", title: claim.statement, state: "open" } } };
  const graded = (grader: object) => ({
    ...envelope,
    id: "evt_claim_graded",
    type: claimEventType("desk", "graded"),
    actortype: "system",
    actorid: "desk",
    data: {
      claim,
      verdict: Verdict.parse({ version: 1, claim: claim.id, outcome: "met", grader, observed: true, at: "2026-12-08T00:00:05Z" }),
      object: { is: "claim", title: claim.statement, state: "graded", outcome: "met" },
    },
  });

  it("passes claims that name themselves, carry the claim, and are graded by someone else", async () => {
    const { results } = await runConformance({ manifest, claimEvents: async () => [made, graded({ kind: "probe", id: "desk.still-closed", version: "1" })] });
    expect(result(results, "claims.events-valid")).toEqual({ id: "claims.events-valid", ok: true });
  });

  it("fails a claimant grading its own claim, and a declared type it never showed", async () => {
    const { results } = await runConformance({ manifest, claimEvents: async () => [graded({ kind: "agent", id: "agt_triage001" })] });
    expect(result(results, "claims.events-valid")?.detail).toBe(
      "events[0]: the claimant grades its own claim; events[0]: a probe claim is graded by its probe desk.still-closed; no event of com.admetos.desk.claim.made",
    );
  });

  it("fails a capability the manifest does not declare, and an agent grader of the claimant's own type", async () => {
    const declared = { ...manifest, mcp: { url: "https://desk.example/mcp", tools: [{ name: "close_ticket", effect: "write" }] } };
    const about = (tool: string) => ({ ...made, data: { ...made.data, claim: { ...claim, capability: { app: "desk", tool } } } });
    const ok = await runConformance({ manifest: declared, claimEvents: async () => [about("close_ticket"), graded({ kind: "probe", id: "desk.still-closed", version: "1" })], notApplicable: { "policy.tools-declared": "x" } });
    expect(result(ok.results, "claims.events-valid")).toEqual({ id: "claims.events-valid", ok: true });
    const bad = await runConformance({ manifest: declared, claimEvents: async () => [about("delete_everything"), graded({ kind: "probe", id: "desk.still-closed", version: "1" })], notApplicable: { "policy.tools-declared": "x" } });
    expect(result(bad.results, "claims.events-valid")?.detail).toBe("events[0]: the claim's capability delete_everything is not a tool mcp.tools declares");
    const attested = { ...claim, claimant: { ...claim.claimant, agentType: "autonomous" }, check: { kind: "attest", attester: { kind: "agent", role: "reviewer" } } };
    const sameRole = { ...graded({ kind: "agent", id: "agt_review001", agentType: "autonomous" }) };
    sameRole.data = { ...sameRole.data, claim: Claim.parse(attested) };
    const r = await runConformance({ manifest, claimEvents: async () => [{ ...made, data: { ...made.data, claim: Claim.parse(attested) } }, sameRole] });
    expect(result(r.results, "claims.events-valid")?.detail).toBe("events[1]: the grader is an agent in the claimant's own role (autonomous)");
  });

  it("fails a person grader that is neither an Admetos subject nor the app's own member URN (ADR 0061)", async () => {
    const attest = Claim.parse({ ...claim, check: { kind: "attest", attester: { kind: "person", role: "reviewer" } } });
    const by = (id: string) => {
      const e = graded({ kind: "person", id });
      return { ...e, data: { ...e.data, claim: attest } };
    };
    const withMade = (id: string) => [{ ...made, data: { ...made.data, claim: attest } }, by(id)];
    for (const id of ["usr_lin00001", "urn:admetos:desk:member:m1"]) {
      const { results } = await runConformance({ manifest, claimEvents: async () => withMade(id) });
      expect(result(results, "claims.events-valid"), id).toEqual({ id: "claims.events-valid", ok: true });
    }
    const { results } = await runConformance({ manifest, claimEvents: async () => withMade("urn:admetos:pipes:member:m1") });
    expect(result(results, "claims.events-valid")?.detail).toBe(
      "events[1]: the person grader urn:admetos:pipes:member:m1 is neither an Admetos subject (usr_...) nor desk's own member URN (urn:admetos:desk:member:<id>)",
    );
  });

  it("is required by a manifest that publishes claims, and not applicable otherwise", async () => {
    const { results } = await runConformance({ manifest });
    expect(result(results, "claims.events-valid")?.detail).toBe("manifest publishes com.admetos.desk.claim.made, com.admetos.desk.claim.graded but no claimEvents adapter was supplied");
    const { results: n } = await runConformance({ manifest: { ...manifest, events: { publishes: [] } }, notApplicable: {} });
    expect(result(n, "claims.events-valid")).toMatchObject({ ok: true, notApplicable: "the manifest publishes no claim events" });
  });
});

describe("proposals.events-valid", () => {
  const H = (n: number) => `sha256:${n.toString(16).padStart(64, "0")}`;
  const manifest = {
    manifestVersion: 1,
    id: "desk",
    name: "Desk",
    description: "Tickets.",
    homepage: "https://desk.example",
    publisher: { name: "Desk Co", url: "https://desk.example" },
    auth: { redirectUris: ["https://desk.example/cb"], scopes: ["openid", "events:publish"] },
    objects: [
      { kind: "routing_rule", is: "document", url: "https://desk.example/r/{id}" },
      { kind: "proposal", is: "work", url: "https://desk.example/proposals/{id}" },
    ],
    events: { publishes: [{ type: proposalEventType("desk", "offered") }, { type: proposalEventType("desk", "accepted") }] },
  };
  const at = "2026-12-08T12:00:00Z";
  const proposal = ChangeProposal.parse({
    version: 1,
    id: "urn:admetos:desk:proposal:p1",
    target: { kind: "routing", ref: "urn:admetos:desk:routing_rule:r1", from: H(1) },
    to: H(2),
    summary: ["Send refund tickets to the billing queue"],
    reason: { kind: "requested" },
    proposer: { kind: "system", id: "desk" },
    replay: {
      version: 1,
      candidate: H(2),
      current: H(1),
      window: { from: "2026-11-08T00:00:00Z", to: at },
      sampled: 4,
      unreplayable: 0,
      unchanged: 3,
      changed: 1,
      stricter: 0,
      looser: 1,
      graded: { stricterOnRefuted: 0, stricterOnMissed: 0, stricterOnMet: 0, looserOnRefuted: 0, looserOnMet: 1 },
      at,
    },
    state: "offered",
    createdAt: at,
    expiresAt: "2026-12-15T12:00:00Z",
  });
  const envelope = { specversion: "1.0", source: "adm://desk", time: at, subject: proposal.id, orgid: "org_acme0001", actortype: "system", actorid: "desk" };
  const offered = { ...envelope, id: "evt_proposal_offered", type: proposalEventType("desk", "offered"), data: { proposal, object: { is: "work", title: "Route refunds to billing", state: "open" } } };
  const accepted = (decidedBy: Record<string, unknown>) => ({
    ...envelope,
    id: "evt_proposal_accepted",
    type: proposalEventType("desk", "accepted"),
    data: {
      proposal: { ...proposal, state: "accepted", decidedAt: at, decidedBy },
      version: { version: 1, target: { kind: "routing", ref: proposal.target.ref }, seq: 2, hash: H(2), parent: H(1), proposal: proposal.id, by: decidedBy, at },
      object: { is: "work", title: "Route refunds to billing", state: "done" },
    },
  });

  it("passes an offer and a person's acceptance", async () => {
    const { results } = await runConformance({ manifest, proposalEvents: async () => [offered, accepted({ kind: "person", id: "usr_ada00001" })] });
    expect(result(results, "proposals.events-valid")).toEqual({ id: "proposals.events-valid", ok: true });
  });

  it("fails a mandate accepting a change that loosens, and a missing type", async () => {
    const { results } = await runConformance({ manifest, proposalEvents: async () => [accepted({ kind: "agent", id: "agt_rev00001", mandate: "mnd_00000000000000000000000000" })] });
    expect(result(results, "proposals.events-valid")?.detail).toBe(
      "events[0]: only a person accepts a change that loosens anything or could not be replayed in full; no event of com.admetos.desk.proposal.offered",
    );
  });

  it("does not apply to a manifest that publishes no proposals", async () => {
    const { results } = await runConformance({ manifest: { ...manifest, events: { publishes: [] } }, notApplicable: {} });
    expect(result(results, "proposals.events-valid")).toMatchObject({ ok: true, notApplicable: "the manifest publishes no proposal events" });
  });
});

describe("policy.compensation-round-trip (ADR 0032 decision 8)", () => {
  it("passes an inverse that restores the record, in the fields the call wrote", async () => {
    const { results } = await runConformance(deskApp());
    expect(result(results, "policy.compensation-round-trip")).toEqual({ id: "policy.compensation-round-trip", ok: true });
  });

  it("fails an inverse that leaves what the call wrote behind", async () => {
    const { results } = await runConformance(deskApp({ inverseRestoresNothing: true }));
    expect(result(results, "policy.compensation-round-trip")?.detail).toBe("close_ticket: reopen_ticket did not restore /result/reason");
  });

  it("fails an inverse with nothing to read the record back", async () => {
    const app = deskApp();
    const tools = app.manifest.mcp!.tools!.map((d) => (d.name === "close_ticket" ? { ...d, observe: undefined } : d));
    const { results } = await runConformance({ ...app, manifest: { ...app.manifest, mcp: { ...app.manifest.mcp!, tools } } });
    expect(result(results, "policy.compensation-round-trip")?.detail).toBe("close_ticket: declares an inverse but no observe, so nothing shows it restores the record");
  });

  it("does not apply when no tool declares an inverse call", async () => {
    const app = deskApp();
    const tools = app.manifest.mcp!.tools!.filter((d) => d.name !== "close_ticket");
    const { results } = await runConformance({ ...app, manifest: { ...app.manifest, mcp: { ...app.manifest.mcp!, tools } }, notApplicable: {} });
    expect(result(results, "policy.compensation-round-trip")).toMatchObject({ ok: true, notApplicable: "no tool in mcp.tools declares an inverse call" });
  });
});

describe("claims.linked-person-graded-by-subject (ADR 0061)", () => {
  const manifest = {
    manifestVersion: 1,
    id: "desk",
    name: "Desk",
    description: "Tickets.",
    homepage: "https://desk.example",
    publisher: { name: "Desk Co", url: "https://desk.example" },
    auth: { redirectUris: ["https://desk.example/cb"], scopes: ["openid", "events:publish"] },
    objects: [
      { kind: "ticket", is: "work", url: "https://desk.example/t/{id}" },
      { kind: "claim", is: "claim", url: "https://desk.example/claims/{id}" },
    ],
    events: { publishes: [{ type: claimEventType("desk", "graded") }] },
  };
  /** The desk's correction, graded by whoever `link` says the person is. */
  const desk = (link: (subject: string) => string) => async (subject: string) => [
    {
      type: claimEventType("desk", "graded"),
      data: { verdict: { grader: { kind: "person", id: link(subject) } } },
    },
  ];
  const rule = async (adapter?: (subject: string) => Promise<unknown[]>) =>
    result((await runConformance({ manifest, ...(adapter ? { linkedPersonClaimEvents: adapter } : {}) })).results, "claims.linked-person-graded-by-subject");

  it("passes an app that grades a linked person as their Admetos subject", async () => {
    expect(await rule(desk((s) => s))).toEqual({ id: "claims.linked-person-graded-by-subject", ok: true });
  });

  it("fails an app that grades a linked person by its own id", async () => {
    expect((await rule(desk(() => "urn:admetos:desk:member:u1")))?.detail).toBe(
      `a person linked to ${LINKED_SUBJECT} graded as urn:admetos:desk:member:u1; name a linked person by their Admetos subject`,
    );
  });

  it("fails an adapter that shows no person grading", async () => {
    expect((await rule(async () => []))?.detail).toBe("linkedPersonClaimEvents returned no claim.graded event a person graded");
  });

  it("does not apply to an app that grades no claims", async () => {
    const { results } = await runConformance({ manifest: { ...manifest, events: { publishes: [] } }, notApplicable: {} });
    expect(result(results, "claims.linked-person-graded-by-subject")).toMatchObject({ ok: true, notApplicable: "the manifest publishes no claim.graded events" });
  });
});
