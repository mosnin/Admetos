/**
 * Review evidence for a stateful ecosystem app. The core suite also supports
 * narrow tests of a single adapter. A partial run must never promote an app.
 *
 * This is a local CI aid. It cannot authenticate a submitted list of results
 * or prove that a test exercises the deployed handler. Use runAssurance in a
 * trusted build and keep the build and deployment evidence separately.
 */
import {
  ACCOUNTS_EVENT_TYPES, AGENT_HOLD_TYPES, parseClaimEventType, parseProposalEventType,
  type AppManifest,
} from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk";
import { ACCESS_EVENTS } from "@admetos/sdk/lifecycle";
import { subscribesTo } from "./check.js";
import {
  AGENT_TOKEN_RULES, CLIENT_PROFILE_RULES, CLIENT_TOOL_RULES, LIFECYCLE_RULES,
  REGISTRY_RULES, RULE_IDS, SIGNATURE_RULES, TOKEN_RULES,
  holdsAgents, runConformance, type AppUnderTest, type CheckResult, type MockIssuer,
} from "./index.js";
import { POLICY_CHECKS } from "./policy.js";

type Problem = "invalid_manifest" | "invalid_evidence" | "unknown_rule" | "duplicate_rule" | "unknown_requirement";

export interface ConformanceAssessment {
  assuranceVersion: 1;
  profile: "stateful-app";
  appId: string | null;
  /** All required automated checks proven in one run. Never permission to deploy or issue a grant. */
  readyForReview: boolean;
  problems: Problem[];
  missingSubscriptions: string[];
  required: string[];
  /** Required but omitted or marked not applicable. Any failure, even on an optional rule, also blocks. */
  unproven: string[];
  passed: string[];
  failed: string[];
  notApplicable: string[];
  /** All rules absent from this run, including optional capabilities. */
  unreported: string[];
}

export interface AssuranceOptions {
  /** Local requirements may add to the profile, never remove from it. For example, REACTION_RULES. */
  alsoRequire?: readonly string[];
}

const universe = [...RULE_IDS];
const known = new Set(universe);
const baseline = [
  "manifest.valid", ...SIGNATURE_RULES,
  "webhook.redelivery-idempotent", "webhook.out-of-order-converges",
  "lifecycle.team-footing-out-of-order",
  ...TOKEN_RULES.filter((id) => id !== "mcp.gateway-token-refused"),
  ...LIFECYCLE_RULES.filter((id) => !id.startsWith("lifecycle.agent-")),
];

function obligations(manifest: AppManifest) {
  const rules = new Set<string>(baseline);
  const agents = !!holdsAgents(manifest);
  const events = new Set<string>(ACCESS_EVENTS.filter((t) => agents || t !== ACCOUNTS_EVENT_TYPES.agentRevoked));
  const include = (ids: readonly string[]) => { for (const id of ids) rules.add(id); };
  if (agents) rules.add("lifecycle.agent-revoked-declared");
  if (manifest.auth.agents) {
    include(AGENT_TOKEN_RULES);
    rules.add("lifecycle.agent-revoked-ends-access");
    include(REGISTRY_RULES);
    events.add(AGENT_HOLD_TYPES.held);
    events.add(AGENT_HOLD_TYPES.released);
  }
  if (manifest.auth.backchannelLogoutUri) rules.add("logout.backchannel-accepted");
  if (manifest.mcp) {
    rules.add("mcp.gateway-token-refused");
    include(CLIENT_TOOL_RULES);
    include(CLIENT_PROFILE_RULES);
    for (const check of POLICY_CHECKS) if (!check.notFor?.(manifest)) rules.add(check.id);
  }
  if (manifest.events.subscribes.some((s) => s.quiet)) rules.add("webhook.quiet-notice-idempotent");
  if (manifest.objects.length) {
    rules.add("objects.urls-on-app-hosts");
    if (manifest.events.publishes.length) rules.add("objects.events-name-their-record");
  }
  if (manifest.events.publishes.length) rules.add("trace.self-initiated-traceparent");
  for (const { type } of manifest.events.publishes) {
    const claim = parseClaimEventType(type);
    if (claim?.app === manifest.id) {
      rules.add("claims.events-valid");
      if (claim.verb === "graded") rules.add("claims.linked-person-graded-by-subject");
    }
    if (parseProposalEventType(type)?.app === manifest.id) rules.add("proposals.events-valid");
  }
  return { rules, missingSubscriptions: [...events].filter((type) => !subscribesTo(manifest, type)) };
}

/** Summarise one trusted run. Never combine dialects, fixtures, caller views or revisions. */
export function assessConformance(
  manifest: unknown, results: readonly CheckResult[], options: AssuranceOptions = {},
): ConformanceAssessment {
  const problems = new Set<Problem>();
  const checked = checkManifest(manifest);
  if (!checked.ok) problems.add("invalid_manifest");
  const { rules, missingSubscriptions } = checked.ok
    ? obligations(checked.manifest) : { rules: new Set(["manifest.valid"]), missingSubscriptions: [] };
  const extras = options.alsoRequire === undefined ? [] : options.alsoRequire;
  if (!Array.isArray(extras) || extras.length > known.size) problems.add("unknown_requirement");
  else for (const id of extras) rules.add(id);
  for (const id of rules) if (!known.has(id)) problems.add("unknown_requirement");

  // Keep the report finite and content-free. A test description, a reason
  // or an exception message can contain a token or product data.
  const outcomes = new Map<string, "passed" | "failed" | "notApplicable">();
  if (!Array.isArray(results) || !results.length || results.length > known.size) problems.add("invalid_evidence");
  else for (const r of results) {
    if (!r || typeof r !== "object" || Array.isArray(r) || !Object.hasOwn(r, "id") ||
        !Object.hasOwn(r, "ok") || typeof r.ok !== "boolean" ||
        (r.notApplicable !== undefined && (typeof r.notApplicable !== "string" || !r.notApplicable.trim() || !r.ok)) ||
        (r.detail !== undefined && (typeof r.detail !== "string" || r.ok))) {
      problems.add("invalid_evidence");
    } else if (!known.has(r.id)) {
      problems.add("unknown_rule");
    } else if (outcomes.has(r.id)) {
      problems.add("duplicate_rule");
    } else {
      outcomes.set(r.id, !r.ok ? "failed" : r.notApplicable !== undefined ? "notApplicable" : "passed");
    }
  }
  const required = universe.filter((id) => rules.has(id));
  const failed = universe.filter((id) => outcomes.get(id) === "failed");
  const unproven = required.filter((id) => !outcomes.has(id) || outcomes.get(id) === "notApplicable");
  return {
    assuranceVersion: 1, profile: "stateful-app", appId: checked.ok ? checked.manifest.id : null,
    readyForReview: !problems.size && !missingSubscriptions.length && !unproven.length && !failed.length,
    problems: [...problems], missingSubscriptions, required, unproven,
    passed: universe.filter((id) => outcomes.get(id) === "passed"),
    failed, notApplicable: universe.filter((id) => outcomes.get(id) === "notApplicable"),
    unreported: universe.filter((id) => !outcomes.has(id)),
  };
}

/** Run the actual product adapters once, returning only rule ids and coverage. */
export async function runAssurance(
  app: AppUnderTest, options: AssuranceOptions & { issuer?: MockIssuer } = {},
): Promise<ConformanceAssessment> {
  const manifest = checkManifest(app.manifest);
  if (!manifest.ok) return assessConformance(app.manifest, [{ id: "manifest.valid", ok: false }], options);
  const alsoRequire = options.alsoRequire ? [...options.alsoRequire] : [];
  const { results } = await runConformance({ ...app, manifest: manifest.manifest }, { issuer: options.issuer });
  return assessConformance(manifest.manifest, results, { alsoRequire });
}
