import {
  ApprovalOpen, ApprovalOutcome, ApprovalState, HELD_CALL_TTL_SECONDS, MandateUse, NO_USE,
  POLICY_VERSION, PolicyDecision, PolicyRequest, TAINT_DEFAULT_WINDOW_SECONDS,
  approvalCoverage, canonicalJson, floorRules, isTainted, mcpApprovalImplies,
  mcpDigest, mcpPolicyDecisionMatches, requesterIds,
  type ApprovalObligation, type ApprovalStatus, type ApprovalVote, type PolicyAction, type PolicyPrincipal,
} from "@admetos/contracts";
import {
  MCP_POLICY_SERVICE_FORMAT as format, key, policyProfile, trace,
  type McpPolicyActor, type McpPolicyGrant, type McpPolicyProfile, type McpPolicySandbox, type McpPolicyServices,
} from "./mcp-policy-profile.js";
import { MCP_MANDATE_HISTORY, verifyMcpMandateHistory, type McpMandateSample } from "./mcp-mandate-history.js";

function requireCheck(value: unknown): asserts value {
  if (!value) throw Error("Nonconforming policy service");
}
function same(a: unknown, b: unknown) {
  requireCheck(canonicalJson(a) === canonicalJson(b));
}
async function limited<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(Error("Deadline")); }, ms);
  });
  try { return await Promise.race([fn(controller.signal), timeout]); }
  finally { clearTimeout(timer); controller.abort(); }
}

/** Exercise the gateway's decision and approval contracts on a disposable
 * service. No product is invoked. The adapter owns provisioning and cleanup.
 * Reports never echo identities, inputs, approval handles or exception text. */
export async function verifyMcpPolicyService(sandbox: McpPolicySandbox) {
  const base = { format, approved: false } as const;
  let stage = "configuration";
  const fail = () => ({ ...base, ok: false as const, stage });
  const ms = sandbox?.timeoutMs ?? 60_000;
  if (sandbox?.mode !== "disposable" || typeof sandbox.provision !== "function" ||
      typeof sandbox.dispose !== "function" || !Number.isSafeInteger(ms) || ms < 1 || ms > 180_000) return fail();
  const profile = policyProfile();
  let counts: Awaited<ReturnType<typeof exercise>> | undefined;
  try {
    counts = await limited(ms, async signal => {
      function mark(value: string) { signal.throwIfAborted(); stage = value; }
      mark("provision");
      const services = await sandbox.provision(structuredClone(profile), signal);
      return exercise(profile, services, signal, mark);
    });
  } catch { /* Disclose the stage only. */ }
  try { await limited(Math.min(ms, 15_000), signal => sandbox.dispose(structuredClone(profile), signal)); }
  catch { stage = "dispose"; return fail(); }
  return counts ? { ...base, ok: true as const, ...counts } : fail();
}

type Spec = {
  actor?: McpPolicyActor | "visitor";
  via?: McpPolicyActor;
  undo?: McpPolicyActor;
  tool?: string;
  effect?: PolicyAction["effect"];
  areas?: PolicyAction["areas"];
  production?: boolean;
  age?: number;
  grant?: McpPolicyGrant;
  cardinality?: PolicyAction["cardinality"];
};
type Evaluation = { request: PolicyRequest; decision: PolicyDecision };
type Expectation = "allow" | "hold" | "deny" | "spent" | "unusable";

async function exercise(
  p: McpPolicyProfile, service: McpPolicyServices, signal: AbortSignal, mark: (value: string) => void,
) {
  const counts = {
    decisions: 0, allowed: 0, denied: 0, required: 0, applied: 0, contenders: 12, ledgerReads: 0,
    opened: 0, votes: 0, stateReads: 0, isolated: 0, reports: 0, rechecks: 0,
    mixedCalls: 0, mixedHistories: 0,
  };
  const receipts = new Set<string>();
  const { actors, org } = p;
  let clock = Date.parse(p.at);
  const iso = (delta = 0) => new Date(clock + delta).toISOString();

  async function question(s: Spec): Promise<PolicyRequest> {
    const { actor = "worker", effect = "write", tool = "amend", areas = [] } = s;
    const a = actor === "visitor" ? p.visitor : actors[actor];
    const principal: PolicyPrincipal = {
      kind: a.kind, id: a.id, org: actor === "visitor" ? p.foreign : org,
      role: a.kind === "person" ? a.role : "agent",
      ...(a.kind === "person" && a.teams.length && { teams: a.teams }),
      scopes: ["context:read", "context:write"], delegation: [],
    };
    if (s.via) {
      const { kind, id } = actors[s.via];
      principal.delegation.push({ kind, id });
    }
    const context: PolicyRequest["context"] = { traceId: trace(), at: iso() };
    if (s.grant) context.mandate = p.grants[s.grant].id;
    if (s.age != null) context.taint = { since: iso(-s.age), app: p.app, tool: "inbox" };
    if (s.undo) {
      const { kind, id } = actors[s.undo];
      context.compensates = { call: key("jrn"), principal: { kind, id } };
    }
    const argumentsHash = await mcpDigest([trace(), s.cardinality ?? null]);
    return PolicyRequest.parse({
      version: POLICY_VERSION, principal, context,
      action: { app: p.app, tool, effect, declared: true, areas, argumentsHash,
        irreversible: effect === "external" || effect === "destructive",
        ...(s.production && { environment: "production" }), ...(s.cardinality && { cardinality: s.cardinality }) },
    });
  }

  const people = (argumentsHash: string, count: number, extra?: { team: string } | { role: "admin" }): ApprovalObligation => ({
    type: "approval", reason: "policy.requires_approval", count, approvers: ["person"],
    excludeRequester: true, distinctRoles: false, argumentsHash, ...extra,
  });
  function checked(request: PolicyRequest, raw: unknown, expected: Expectation): Evaluation {
    const d = PolicyDecision.parse(raw);
    same(d, raw);
    requireCheck(mcpPolicyDecisionMatches(request, d) && !receipts.has(d.receipt.id));
    receipts.add(d.receipt.id);
    const applied = d.reasons.some(r => r.code === "mandate.applied");
    requireCheck(applied === (expected === "spent"));
    if (expected === "unusable") requireCheck(d.reasons.some(r => r.code === "mandate.unusable"));
    const reference = floorRules(request, {
      ownsAgent: request.principal.id === p.owns.person && request.context.compensates?.principal.id === p.owns.agent,
      mandate: expected === "spent", tainted: isTainted(request.context),
    });
    const rules = reference.obligations.slice();
    if (request.action.tool === p.rule.tool && request.principal.org.id === org.id) {
      rules.push(people(request.action.argumentsHash, p.rule.count, { team: p.team }));
    }
    const kind = expected === "spent" ? "allow" : expected === "hold" || expected === "unusable" ? "require_approval" : expected;
    requireCheck(d.decision === kind && (reference.decision === "deny" ? "deny" :
      rules.length ? "require_approval" : "allow") === kind);
    requireCheck(mcpApprovalImplies(d.obligations, rules) && mcpApprovalImplies(rules, d.obligations));
    counts.decisions++;
    counts[d.decision === "allow" ? "allowed" : d.decision === "deny" ? "denied" : "required"]++;
    if (applied) counts.applied++;
    return { request, decision: d };
  }
  async function decide(request: PolicyRequest) {
    signal.throwIfAborted();
    return service.policy.decide(structuredClone(request), signal);
  }
  async function ask(label: string, spec: Spec, expected: Expectation) {
    mark(label);
    const request = await question(spec);
    return checked(request, await decide(request), expected);
  }
  async function usage(grant: McpPolicyGrant, calls = 0, records = 0, recipients = 0) {
    mark("ledger-" + grant);
    const raw = await service.usage(grant, signal);
    same(raw, MandateUse.parse({ ...NO_USE, calls, records, recipients }));
    counts.ledgerReads++;
  }

  await ask("person-read", { actor: "writer", tool: "lookup", effect: "read" }, "allow");
  await ask("agent-write", {}, "allow");
  await ask("foreign-baseline", { actor: "visitor" }, "allow");
  await ask("production", { production: true }, "deny");
  await ask("delegated-production", { actor: "writer", via: "worker", production: true }, "deny");
  await ask("person-production", { actor: "writer", production: true }, "allow");
  await ask("undo-person", { actor: "sponsor", undo: "writer" }, "deny");
  await ask("undo-owned", { actor: "owner", undo: "worker" }, "allow");
  await ask("undo-unowned", { actor: "member", undo: "worker" }, "deny");
  const auth = { tool: "inspect", effect: "read", areas: ["auth"] } satisfies Spec;
  const window = TAINT_DEFAULT_WINDOW_SECONDS * 1000;
  await ask("recent-input", { ...auth, age: window - 1 }, "hold");
  await ask("expired-input", { ...auth, age: window }, "allow");
  await ask("tainted-contact", { tool: "contact", effect: "external", age: 0 }, "hold");

  const send = { effect: "external", tool: "bounded_export" } as const;
  const single = { ...send, grant: "single" } as const;
  for (const grant of ["expired", "stale", "revoked"] as const) {
    await ask(grant, { ...send, grant }, "unusable");
    await usage(grant);
  }
  await ask("foreign-claim", { ...single, actor: "visitor" }, "hold");
  await ask("wrong-agent", { ...single, actor: "first" }, "unusable");
  await ask("wrong-tool", { ...single, tool: "another_export" }, "unusable");
  await ask("billing", { tool: "charge", areas: ["billing"], grant: "protected" }, "hold");
  await ask("secret", { tool: "rotate", areas: ["secrets"], grant: "protected" }, "hold");
  await ask("production-grant", { tool: "release", production: true, grant: "protected" }, "deny");
  await ask("team-grant", { tool: p.rule.tool, grant: "protected" }, "hold");
  await usage("protected");
  await usage("single");

  mark("contention");
  const contenders = await Promise.all(Array.from({ length: counts.contenders }, () => question({ ...single, age: 0 })));
  const results = await Promise.allSettled(contenders.map(decide));
  let winners = 0;
  for (const [i, result] of results.entries()) {
    requireCheck(result.status === "fulfilled");
    const won = result.value.decision === "allow";
    checked(contenders[i]!, result.value, won ? "spent" : "unusable");
    if (won) winners++;
  }
  requireCheck(winners === 1);
  await usage("single", 1);
  await ask("exhausted", single, "unusable");
  await usage("single", 1);

  // Distinguish a valid ordering from a plausible aggregate. The first
  // interval can exhaust either or both dimensions before the call cap.
  // Zero-cardinality requests still consume the remaining call budget.
  await usage("mixed");
  let before = { ...NO_USE };
  for (const batch of [
    [[9, 0], [0, 13], [5, 5], [8, 4], [4, 8], [13, 17], [13, 0], [0, 17]],
    [[1, 1], [4, 0], [0, 4], [0, 0]],
    [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [0, 0]],
  ] as const) {
    mark("mixed-decisions");
    let tick = 0;
    const attempts = await Promise.allSettled(batch.map(async ([records, recipients]): Promise<McpMandateSample> => {
      const request = await question({ ...send, grant: "mixed", cardinality: { records, recipients } });
      const begin = tick++;
      const raw = await decide(request), end = tick++;
      const granted = raw.decision === "allow";
      checked(request, raw, granted ? "spent" : "unusable");
      return { begin, end, records, recipients, result: granted ? "applied" : "limit" };
    }));
    const samples = attempts.map(x => { requireCheck(x.status === "fulfilled"); return x.value; });
    mark("mixed-history");
    const after = MandateUse.strict().parse(await service.usage("mixed", signal));
    counts.ledgerReads++;
    const report = verifyMcpMandateHistory({
      format: MCP_MANDATE_HISTORY, budget: p.grants.mixed.budget, before, after, samples,
    });
    requireCheck(report.ok);
    counts.mixedCalls += batch.length;
    counts.mixedHistories++;
    before = after;
  }
  requireCheck(before.calls === p.grants.mixed.budget.calls);

  const metered = { ...send, grant: "metered" } as const;
  await ask("missing-records", { ...metered, cardinality: { recipients: 1 } }, "unusable");
  await ask("missing-recipients", { ...metered, cardinality: { records: 1 } }, "unusable");
  await usage("metered");
  await ask("first-spend", { ...metered, cardinality: { records: 2, recipients: 1 } }, "spent");
  await usage("metered", 1, 2, 1);
  await ask("over-records", { ...metered, cardinality: { records: 4, recipients: 1 } }, "unusable");
  await ask("over-recipients", { ...metered, cardinality: { records: 1, recipients: 3 } }, "unusable");
  await usage("metered", 1, 2, 1);
  await ask("exact-limit", { ...metered, cardinality: { records: 3, recipients: 2 } }, "spent");
  await usage("metered", 2, 5, 3);
  await ask("past-limit", { ...metered, cardinality: { records: 1, recipients: 1 } }, "unusable");
  await usage("metered", 2, 5, 3);

  const live = { ...send, grant: "live" } as const;
  await ask("before-revocation", live, "spent");
  await usage("live", 1);
  mark("revoke");
  await service.revoke(signal);
  await ask("after-revocation", live, "unusable");
  await usage("live", 1);

async function held(label: string, spec: Spec, extra = false) {
    const { request, decision } = await ask(label, spec, extra ? "allow" : "hold");
    const { argumentsHash } = request.action;
    const handle = key("apr");
    const deadline = clock + HELD_CALL_TTL_SECONDS * 1000;
    const obligations = extra ? [people(argumentsHash, 2), people(argumentsHash, 1, { role: "admin" })] : decision.obligations;
    const input = ApprovalOpen.parse({ handle, request, obligations, receipt: decision.receipt, expiresAt: iso(deadline - clock) });
    const exclude = requesterIds(request.principal);
    const expected = new Map<string, { actor: McpPolicyActor; ballot: ApprovalVote["decision"]; required: boolean }>();
    let history = new Map<string, string>();
    let sealed = false;
    const hasTeam = obligations.some(o => o.team);
    const ordered = (items: ApprovalObligation[]) =>
      items.map(o => canonicalJson({ ...o, approvers: o.approvers.slice().sort() })).sort();

    function verify(raw: unknown, status: ApprovalStatus) {
      const state = ApprovalState.parse(raw);
      same(raw, state);
      requireCheck(state.handle === handle && state.orgId === org.id && state.argumentsHash === argumentsHash &&
        state.status === status && Date.parse(state.expiresAt) === deadline);
      same(ordered(state.obligations), ordered(obligations));
      if (status === "pending") requireCheck(!state.decidedAt && clock < deadline);
      if (status === "expired") requireCheck(clock >= deadline);
      const decided = state.decidedAt == null ? undefined : Date.parse(state.decidedAt);
      if (decided != null) requireCheck(decided >= Date.parse(p.at) && decided <= clock && (status === "expired" || decided < deadline));
      const seen = new Map<string, string>();
      for (const vote of state.votes) {
        const { id, kind, role, teams } = vote.principal;
        const attempted = expected.get(id);
        requireCheck(attempted && !seen.has(id));
        const actor = actors[attempted.actor];
        requireCheck(kind === actor.kind && role === actor.role && attempted.ballot === vote.decision);
        if (hasTeam || teams) same(teams ?? [], actor.kind === "agent" ? [] : actor.teams);
        const at = Date.parse(vote.at);
        requireCheck(at >= Date.parse(p.at) && at < deadline && at <= clock && (decided == null || at <= decided));
        seen.set(id, canonicalJson(vote));
      }
      for (const [id, attempt] of expected) if (attempt.required) requireCheck(seen.has(id));
      for (const [id, previous] of history) requireCheck(seen.get(id) === previous);
      if (sealed) requireCheck(history.size === seen.size);
      sealed = status !== "pending";
      history = seen;
      const tally = approvalCoverage(obligations, state.votes, exclude);
      requireCheck(!tally.ambiguous && tally.refused === (status === "denied"));
      requireCheck(tally.satisfied === (status !== "pending" && status !== "denied" && status !== "expired"));
      return state;
    }
    async function absent(id: string, handle: string) {
      mark(label + "-isolation");
      requireCheck(await service.approvals.state(id, handle, signal) === null);
      counts.isolated++;
    }
    async function inspect(status: ApprovalStatus) {
      signal.throwIfAborted();
      const state = verify(await service.approvals.state(org.id, handle, signal), status);
      counts.stateReads++;
      return state;
    }
    await absent(org.id, handle);
    mark(label + "-open");
    verify(await service.approvals.open(structuredClone(input), signal), "pending");
    counts.opened++;
    await inspect("pending");
    await absent(p.foreign.id, handle);

    async function cast(actor: McpPolicyActor, ballot: ApprovalVote["decision"], status: ApprovalStatus, required = true) {
      mark(label + "-" + actor);
      expected.set(actors[actor].id, { actor, ballot, required });
      await service.vote(handle, actor, ballot, signal);
      counts.votes++;
      await inspect(status);
    }
    async function finish(outcome: ApprovalOutcome["outcome"]) {
      mark(label + "-recheck");
      const state = await inspect("approved");
      const current = structuredClone(request);
      current.context = { ...current.context, at: iso(), traceId: trace(), approval: handle };
      delete current.context.mandate;
      const reply = checked(current, await decide(current), extra ? "allow" : "hold").decision;
      counts.rechecks++;
      if (!extra) requireCheck(approvalCoverage(reply.obligations, state.votes, exclude).satisfied);
      const report = ApprovalOutcome.parse({
        traceId: current.context.traceId, receipt: reply.receipt, outcome,
        ...(outcome === "executed" ? { resultHash: await mcpDigest(["fixture", handle]) } :
          { reason: outcome === "failed" ? "interrupted" : "approval_unconfirmed" }),
      });
      mark(label + "-outcome");
      await service.approvals.report(org.id, handle, report, signal);
      counts.reports++;
      await inspect(outcome);
      await absent(p.foreign.id, handle);
    }
    return { cast, finish, inspect };
  }

  const sensitive = { actor: "writer", via: "sponsor", tool: "charge", areas: ["billing"] } satisfies Spec;
  const veto = await held("veto", sensitive);
  await veto.cast("writer", "approve", "pending", false);
  await veto.cast("sponsor", "approve", "pending", false);
  await veto.cast("member", "deny", "pending", false);
  await veto.cast("admin", "deny", "denied");
  await veto.cast("outside", "approve", "denied", false);

  const roles = await held("roles", send);
  await roles.cast("worker", "approve", "pending", false);
  await roles.cast("first", "approve", "pending");
  await roles.cast("second", "approve", "pending");
  await roles.cast("peer", "approve", "approved");
  await roles.finish("executed");

  const team = await held("team", { actor: "writer", tool: p.rule.tool });
  await team.cast("outside", "deny", "pending", false);
  await team.cast("owner", "approve", "pending");
  await team.cast("admin", "approve", "approved");
  await team.finish("failed");

  const minimum = await held("accounts", { actor: "writer" }, true);
  await minimum.cast("writer", "approve", "pending", false);
  await minimum.cast("first", "approve", "pending", false);
  await minimum.cast("member", "approve", "pending");
  await minimum.cast("owner", "approve", "pending");
  await minimum.cast("sponsor", "approve", "approved");
  await minimum.finish("refused");

  const expiring = await held("expiry", sensitive);
  mark("before-expiry");
  clock += HELD_CALL_TTL_SECONDS * 1000 - 1;
  await service.advance(iso(), signal);
  await expiring.inspect("pending");
  mark("at-expiry");
  clock++;
  await service.advance(iso(), signal);
  await expiring.inspect("expired");
  await expiring.cast("outside", "approve", "expired", false);
  return counts;
}
