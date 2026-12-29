import {
  Mandate, MANDATE_VERSION, type ApprovalOpen, type ApprovalOutcome, type ApprovalState,
  type ApprovalVote, type MandateUse, type PolicyDecision, type PolicyRequest,
} from "@admetos/contracts";

export const MCP_POLICY_SERVICE_FORMAT = "admetos.mcp-policy-service/v1";
export const trace = () => crypto.randomUUID().replaceAll("-", "");
export const key = (kind: string) => kind + "_" + trace().slice(0, 26);

/** A random, disposable profile. No issuer, URLs, secrets or product data. */
export function policyProfile() {
  const at = Math.floor(Date.now() / 1000) * 1000;
  const date = (delta: number) => new Date(at + delta).toISOString();
  const team = key("tem");
  const org = { id: key("org"), slug: "primary-" + trace().slice(0, 18) };
  const foreign = { id: key("org"), slug: "foreign-" + trace().slice(0, 18) };
  const person = (role: "owner" | "admin" | "member", member = false) => ({
    kind: "person" as const, id: key("usr"), role, teams: member ? [team] : [],
  });
  const agent = (role: string) => ({ kind: "agent" as const, id: key("agt"), role });
  const actors = {
    writer: person("admin"), sponsor: person("owner"), owner: person("member", true), admin: person("admin", true),
    outside: person("admin"), member: person("member"), worker: agent("worker"),
    first: agent("reviewer"), second: agent("reviewer"), peer: agent("auditor"),
  };
  const visitor = agent("worker");
  const version = "fixture/v1";
  const app = "mcp-fixture";
  function issue(budget: Mandate["budget"], options?: Partial<Mandate>) {
    return Mandate.parse({
      version: MANDATE_VERSION, id: key("mnd"), org: org.id, grantee: { agent: actors.worker.id, version },
      app, tools: ["bounded_export"], constraints: "", budget, purpose: "Disposable conformance test",
      grantedAt: date(-60_000), expiresAt: date(3_600_000), grantedBy: actors.sponsor.id, status: "granted",
      ...options,
    });
  }
  const grants = {
    single: issue({ calls: 1 }),
    mixed: issue({ calls: 6, records: 13, recipients: 17 }),
    metered: issue({ calls: 3, records: 5, recipients: 3 }),
    stale: issue({ calls: 1 }, { grantee: { agent: actors.worker.id, version: "fixture/v0" } }),
    expired: issue({ calls: 1 }, { expiresAt: date(0) }),
    revoked: issue({ calls: 1 }, { status: "revoked", revokedAt: date(-1_000) }),
    protected: issue({ calls: 4 }, { tools: ["team_review", "charge", "rotate", "release"] }),
    live: issue({ calls: 2 }),
  };
  return {
    format: MCP_POLICY_SERVICE_FORMAT, at: date(0), org, foreign, actors, visitor, app, version, team, grants,
    owns: { person: actors.owner.id, agent: actors.worker.id },
    // Only one extra workspace rule. It applies to every team_review in the primary workspace.
    rule: { org: org.id, app, tool: "team_review", count: 2, team },
  } as const;
}

export type McpPolicyProfile = ReturnType<typeof policyProfile>;
export type McpPolicyActor = keyof McpPolicyProfile["actors"];
export type McpPolicyGrant = keyof McpPolicyProfile["grants"];

/** Use the same clients the gateway uses and actual state from the disposable
 * primary. Only the owner can bind these hooks to test identities and storage. */
export interface McpPolicyServices {
  policy: { decide(request: PolicyRequest, signal: AbortSignal): Promise<PolicyDecision> };
  approvals: {
    open(input: ApprovalOpen, signal: AbortSignal): Promise<ApprovalState>;
    state(orgId: string, handle: string, signal: AbortSignal): Promise<ApprovalState | null>;
    report(orgId: string, handle: string, outcome: ApprovalOutcome, signal: AbortSignal): Promise<void>;
  };
  /** Authenticate a disposable actor. A refused or ignored ballot is allowed for ineligible voters. */
  vote(handle: string, actor: McpPolicyActor, decision: ApprovalVote["decision"], signal: AbortSignal): Promise<void>;
  /** Inspect committed use directly, independently of decision responses. */
  usage(grant: McpPolicyGrant, signal: AbortSignal): Promise<MandateUse>;
  /** Revoke the disposable live grant as the workspace owner. */
  revoke(signal: AbortSignal): Promise<void>;
  /** Advance only the test service clock to this instant. */
  advance(at: string, signal: AbortSignal): Promise<void>;
}

export interface McpPolicySandbox {
  mode: "disposable";
  /** Whole run, 1–180000 ms, default 60 seconds. Cleanup has a separate deadline. */
  timeoutMs?: number;
  provision(profile: McpPolicyProfile, signal: AbortSignal): Promise<McpPolicyServices>;
  /** Idempotent. Also invoked after partial setup and cancellation. */
  dispose(profile: McpPolicyProfile, signal: AbortSignal): Promise<void>;
}
