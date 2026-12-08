import { describe, expect, it } from "vitest";
import { Claim, claimEventType, Verdict } from "@admetos/contracts";
import { runConformance, touchesRuntime, type CheckResult } from "../src/index.js";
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

  it("is required by a manifest that publishes claims, and not applicable otherwise", async () => {
    const { results } = await runConformance({ manifest });
    expect(result(results, "claims.events-valid")?.detail).toBe("manifest publishes com.admetos.desk.claim.made, com.admetos.desk.claim.graded but no claimEvents adapter was supplied");
    const { results: n } = await runConformance({ manifest: { ...manifest, events: { publishes: [] } }, notApplicable: {} });
    expect(result(n, "claims.events-valid")).toMatchObject({ ok: true, notApplicable: "the manifest publishes no claim events" });
  });
});
