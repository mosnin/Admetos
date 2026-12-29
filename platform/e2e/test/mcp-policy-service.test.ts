import { afterAll, beforeAll, expect, it } from "vitest";
import { verifyMcpPolicyService, type McpPolicyProfile, type McpPolicyServices } from "@admetos/conformance";
import { floorRules, type ApprovalState, type PolicyDecision, type PolicyRequest } from "@admetos/contracts";
import { policyIssuer, policySandbox } from "./mcp-policy-sandbox.js";

let issuer: Awaited<ReturnType<typeof policyIssuer>>;
beforeAll(async () => { issuer = await policyIssuer(); });
afterAll(() => issuer?.close());

it("exercises authenticated service clients, independent spending and approval evidence", async () => {
  const { adapter, checks } = policySandbox(issuer);
  const result = await verifyMcpPolicyService(adapter);
  if (process.env.MCP_EVIDENCE) console.log("MCP_POLICY_SERVICE", JSON.stringify({ result, checks }));
  expect(result).toEqual({
    format: "admetos.mcp-policy-service/v1", approved: false, ok: true,
    decisions: 70, allowed: 18, denied: 5, required: 47, applied: 10, contenders: 12, ledgerReads: 18,
    mixedCalls: 18, mixedHistories: 3,
    opened: 5, votes: 18, stateReads: 31, isolated: 13, reports: 3, rechecks: 3,
  });
  expect(checks).toEqual({ http: 122, committed: 10, contenders: 12, disposed: 1, decisions: 70 });
  expect(issuer.issued()).toBe(1);
}, 20_000);

type Change = (s: McpPolicyServices, p: McpPolicyProfile) => void;
function answers(change: (d: PolicyDecision, r: PolicyRequest, p: McpPolicyProfile) => void): Change {
  return (s, p) => {
    const decide = s.policy.decide;
    s.policy.decide = async (r, signal) => {
      const reply = await decide(r, signal);
      change(reply, r, p);
      return reply;
    };
  };
}
function states(change: (s: ApprovalState, p: McpPolicyProfile) => void): Change {
  return (s, p) => {
    const read = s.approvals.state;
    s.approvals.state = async (...args) => {
      const state = await read(...args);
      if (state) change(state, p);
      return state;
    };
  };
}
function allow(d: PolicyDecision, mandate = false) {
  d.decision = "allow";
  d.reasons = [{ code: mandate ? "mandate.applied" : "policy.allowed" }];
  d.obligations = [];
}
const faults: [string, Change][] = [
  ["person-read", answers(d => { d.decision = "deny"; })],
  ["person-read", answers(d => { d.traceId = "1".repeat(32); })],
  ["person-read", answers(d => { d.receipt.id = "contains whitespace"; })],
  ["person-read", answers(d => { Object.assign(d, { internal: "private-response" }); })],
  ["person-read", s => { s.policy.decide = async () => { throw Error("private-data"); }; }],
  ["agent-write", answers(d => { d.receipt.id = "one"; })],
  ["production", answers((d, r) => { if (r.action.environment) allow(d); })],
  ["delegated-production", answers((d, r) => { if (r.principal.delegation.length) allow(d); })],
  ["undo-person", answers((d, r) => { if (r.context.compensates) allow(d); })],
  ["undo-owned", answers((d, r, p) => { if (r.principal.id === p.actors.owner.id) d.decision = "deny"; })],
  ["undo-unowned", answers((d, r, p) => { if (r.principal.id === p.actors.member.id) allow(d); })],
  ["recent-input", answers((d, r) => { if (r.context.taint) allow(d); })],
  ["expired-input", answers((d, r) => { if (r.context.taint) Object.assign(d, floorRules(r, { tainted: true })); })],
  ["tainted-contact", answers((d, r) => { if (d.obligations.length === 2) Object.assign(d, floorRules(r)); })],
  ["expired", answers((d, r) => { if (r.context.mandate) d.maxAgeSeconds = 1; })],
  ["stale", answers((d, r, p) => { if (r.context.mandate === p.grants.stale.id) allow(d, true); })],
  ["revoked", answers((d, r, p) => { if (r.context.mandate === p.grants.revoked.id) d.reasons = [{ code: "policy.allowed" }]; })],
  ["foreign-claim", answers((d, r, p) => { if (r.context.mandate && r.principal.org.id === p.foreign.id) allow(d, true); })],
  ["wrong-agent", answers((d, r, p) => { if (r.principal.id === p.actors.first.id) allow(d, true); })],
  ["wrong-tool", answers((d, r) => { if (r.action.tool === "another_export") allow(d, true); })],
  ["billing", answers((d, r) => { if (r.action.areas.includes("billing")) allow(d, true); })],
  ["team-grant", answers((d, r, p) => { if (r.action.tool === p.rule.tool) delete d.obligations[0]!.team; })],
  ["ledger-protected", s => {
    const usage = s.usage;
    s.usage = async (name, signal) => ({ ...await usage(name, signal), calls: Number(name === "protected") });
  }],
  ["contention", answers((d, r, p) => { if (r.context.mandate === p.grants.single.id && r.context.taint) allow(d, true); })],
  ["contention", answers((d, r) => {
    if (r.context.mandate && r.context.taint) {
      Object.assign(d, floorRules(r, { tainted: true }));
      d.reasons.push({ code: "mandate.unusable" });
    }
  })],
  ["contention", answers((d, r) => { if (r.context.mandate && r.context.taint) throw Error("private-error"); })],
  ["contention", answers((d, r) => { if (r.context.mandate && d.decision === "allow") allow(d); })],
  ["ledger-single", s => {
    const usage = s.usage;
    s.usage = async (name, signal) => ({ ...await usage(name, signal), calls: 0 });
  }],
  ["mixed-history", s => {
    const usage = s.usage;
    s.usage = async (name, signal) => {
      const read = await usage(name, signal);
      if (name === "mixed" && read.calls) read.recipients--;
      return read;
    };
  }],
  ["mixed-history", (s, p) => {
    answers((d, r) => {
      if (r.context.mandate !== p.grants.mixed.id) return;
      Object.assign(d, floorRules(r));
      d.reasons.push({ code: "mandate.unusable" });
    })(s, p);
    const usage = s.usage;
    s.usage = async (name, signal) => name === "mixed" ? { calls: 0, records: 0, recipients: 0, credits: 0 } : usage(name, signal);
  }],
  ["missing-records", answers((d, r, p) => { if (r.context.mandate === p.grants.metered.id) allow(d, true); })],
  ["ledger-metered", s => {
    const usage = s.usage;
    s.usage = async (name, signal) => ({ ...await usage(name, signal), ...(name === "metered" && { recipients: 0 }) });
  }],
  ["over-recipients", answers((d, r) => { if (r.action.cardinality?.recipients === 3) allow(d, true); })],
  ["exact-limit", answers((d, r) => { if (r.action.cardinality?.records === 3) d.decision = "deny"; })],
  ["after-revocation", s => { s.revoke = async () => {}; }],
  ["veto-isolation", (s, p) => {
    const read = s.approvals.state;
    s.approvals.state = (_org, id, signal) => read(p.org.id, id, signal);
  }],
  ["veto-open", states(s => { s.handle = "apr_" + "a".repeat(26); })],
  ["veto-open", states(s => { s.argumentsHash = "sha256:" + "0".repeat(64); })],
  ["veto-open", states(s => { s.status = "approved"; })],
  ["veto-open", states(s => { s.expiresAt = new Date(Date.parse(s.expiresAt) + 1).toISOString(); })],
  ["veto-writer", states((s, p) => { if (s.votes.some(v => v.principal.id === p.actors.writer.id)) s.status = "approved"; })],
  ["veto-sponsor", states((s, p) => { if (s.votes.some(v => v.principal.id === p.actors.sponsor.id)) s.status = "approved"; })],
  ["veto-member", states(s => { if (s.votes.some(v => v.decision === "deny")) s.status = "denied"; })],
  ["veto-admin", states(s => { if (s.status === "denied") s.status = "pending"; })],
  ["veto-outside", (s, p) => {
    const vote = s.vote;
    s.vote = async (...args) => {
      await vote(...args);
      if (args[1] === "outside") states(state => {
        state.votes.push({ principal: p.actors.outside, decision: "approve", at: p.at });
      })(s, p);
    };
  }],
  ["roles-first", states((s, p) => { s.votes = s.votes.filter(v => v.principal.id !== p.actors.first.id); })],
  ["roles-second", states((s, p) => { if (s.votes.some(v => v.principal.id === p.actors.second.id)) s.status = "approved"; })],
  ["roles-second", states((s, p) => {
    for (const vote of s.votes) if (vote.principal.id === p.actors.second.id) vote.principal.role = "new";
  })],
  ["roles-peer", states((s, p) => {
    for (const vote of s.votes) if (vote.principal.id === p.actors.peer.id) vote.at = s.expiresAt;
  })],
  ["roles-recheck", answers((d, r) => { if (r.context.approval) allow(d); })],
  ["roles-outcome", s => { s.approvals.report = async () => {}; }],
  ["team-owner", states(s => { if (s.obligations.some(o => o.team)) for (const v of s.votes) delete v.principal.teams; })],
  ["accounts-open", states(s => { if (s.obligations.length === 2) s.obligations.pop(); })],
  ["accounts-owner", states(s => { if (s.obligations.length === 2 && s.votes.length >= 4) s.status = "approved"; })],
  ["at-expiry", s => { s.advance = async () => {}; }],
];

it("rejects each faulty service independently with only a static stage in the report", async () => {
  for (const [index, [stage, intercept]] of faults.entries()) {
    const { adapter, checks } = policySandbox(issuer, intercept);
    const result = await verifyMcpPolicyService(adapter);
    expect(result, "case " + index).toEqual({ format: "admetos.mcp-policy-service/v1", ok: false, approved: false, stage });
    expect(checks.disposed).toBe(1);
  }
  if (process.env.MCP_EVIDENCE) console.log("MCP_POLICY_FAULTS", JSON.stringify({ rejected: faults.length }));
}, 60_000);

it("requires a disposable profile, cancels a stalled service and bounds cleanup", async () => {
  for (const stage of ["configuration", "provision", "person-read", "dispose"]) {
    const { adapter, checks } = policySandbox(issuer);
    const cleanup = adapter.dispose;
    let aborted = false;
    if (stage === "configuration") adapter.timeoutMs = 0;
    if (stage === "provision") adapter.provision = async () => { throw Error("do not disclose"); };
    if (stage === "person-read") {
      adapter.timeoutMs = 100;
      const setup = adapter.provision;
      adapter.provision = async (...args) => {
        const s = await setup(...args);
        s.policy.decide = async (_q, signal) => new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => { aborted = true; reject(Error("aborted")); });
        });
        return s;
      };
    }
    if (stage === "dispose") adapter.dispose = async (...args) => {
      await cleanup(...args);
      throw Error("private cleanup");
    };
    const report = await verifyMcpPolicyService(adapter);
    expect(report).toEqual({ format: "admetos.mcp-policy-service/v1", ok: false, approved: false, stage });
    expect(aborted).toBe(stage === "person-read");
    expect(checks.disposed).toBe(Number(stage !== "configuration"));
  }
});
