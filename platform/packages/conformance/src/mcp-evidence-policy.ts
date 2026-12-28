import { Sha256Ref, Slug, mcpDigest } from "@admetos/contracts";
import { base64url } from "jose";
import { record } from "@admetos/sdk/mcp-wire";
import { z } from "zod";

// Public planning inputs only. A target can have up to 2,048 reviewed
// products. Each group has its own keys, separate from the journal keeper.
export const EvidenceKey = z.strictObject({
  kid: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/).refine(s => {
    try { return base64url.encode(base64url.decode(s)) === s; } catch { return false; }
  }),
});
const group = {
  quorum: z.int().min(1).max(16),
  reviewers: z.array(EvidenceKey).min(1).max(16),
};
const app = Slug.refine(v => v !== "admetos");
const Subject = z.strictObject({
  targetId: Sha256Ref, buildId: Sha256Ref, tier: z.enum(["rehearsal", "staging", "production"]),
  products: z.array(z.strictObject({ app, releaseId: Sha256Ref })).max(2048),
});
const Policy = z.strictObject({
  maxAgeSeconds: z.int().min(1).max(30 * 86400),
  maxSilenceSeconds: z.int().min(1).max(3600),
  custodian: EvidenceKey,
  platform: z.strictObject(group),
  security: z.strictObject(group),
  products: z.array(z.strictObject({ app, ...group })).max(2048),
});
const version = "admetos.mcp-evidence-plan/v1";
export const Plan = z.strictObject({
  format: z.literal(version), subject: Subject, policy: Policy, planId: Sha256Ref,
});
export type McpEvidencePlan = z.infer<typeof Plan>;
export type EvidenceGroup = McpEvidencePlan["policy"]["platform"];
export type EvidenceDecision = "support" | "hold" | "withdraw";

export function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid MCP release evidence");
}

// Bound attacker-controlled collections before schema traversal can
// allocate a diagnostic for every malformed element.
function bound(subject: unknown, policy: unknown) {
  check(record(subject) && Array.isArray(subject.products) && subject.products.length <= 2048);
  check(record(policy) && Array.isArray(policy.products) && policy.products.length <= 2048);
  let seats = 0;
  for (const group of [policy.platform, policy.security, ...policy.products]) {
    check(record(group) && Array.isArray(group.reviewers) && group.reviewers.length <= 16);
    seats += group.reviewers.length;
    check(seats <= 4096);
  }
}

function validate(plan: McpEvidencePlan) {
  const { policy, subject } = plan;
  const ids = subject.products.map(t => t.app);
  check(ids.length === policy.products.length &&
    ids.every((id, i) => (!i || ids[i - 1]! < id) && id === policy.products[i]!.app));
  check(new Set(subject.products.map(t => t.releaseId)).size === ids.length);
  const keys = [policy.custodian];
  for (const { quorum, reviewers } of [policy.platform, policy.security, ...policy.products]) {
    check(quorum <= reviewers.length && reviewers.every((r, i) => !i || reviewers[i - 1]!.kid < r.kid));
    keys.push(...reviewers);
  }
  check(keys.length <= 4097);
  check(new Set(keys.map(k => k.kid)).size === keys.length && new Set(keys.map(k => k.x)).size === keys.length);
}

/** Create a public review target. Verify actual key ownership, role
 * separation, product coverage and artifact provenance before pinning it. */
export async function createMcpEvidencePlan(subject: unknown, policy: unknown): Promise<McpEvidencePlan> {
  try {
    bound(subject, policy);
    const fields = { format: version, subject: Subject.parse(subject), policy: Policy.parse(policy) } as const;
    const plan = { ...fields, planId: await mcpDigest(fields) };
    validate(plan);
    return plan;
  } catch { throw new TypeError("Invalid evidence target or reviewer policy"); }
}

/** @internal Take a fresh snapshot before awaiting anything. */
export async function pinnedPlan(input: unknown, expected: string) {
  check(record(input));
  bound(input.subject, input.policy);
  const plan = Plan.parse(input);
  validate(plan);
  const { planId, ...fields } = plan;
  check(expected === planId && await mcpDigest(fields) === expected);
  return plan;
}

export type Observation = { decision: EvidenceDecision; at: number };
export type EvidenceView = Map<string, Observation>;

/** @internal Exactly one current observation per key. A hold is persistent.
 * A withdrawal only removes that key's own support. */
export function replaceObservation(view: EvidenceView, kid: string, update: Observation) {
  if (update.decision === "withdraw") check(view.get(kid)?.decision === "support");
  view.set(kid, update);
}

export function evaluateGroup(group: EvidenceGroup, view: EvidenceView, maxAge: number, now: number) {
  const expiries: number[] = [];
  let holds = 0, withdrawn = 0, expired = 0, missing = 0;
  for (const { kid } of group.reviewers) {
    const latest = view.get(kid);
    if (!latest) missing++;
    else if (latest.decision === "hold") holds++;
    else if (latest.decision === "withdraw") withdrawn++;
    else if (latest.at + maxAge <= now) expired++;
    else expiries.push(latest.at + maxAge);
  }
  // A quorum of q remains through exactly the q-th latest expiry, exclusive.
  expiries.sort((a, b) => b - a);
  const until = holds ? null : expiries[group.quorum - 1] ?? null;
  return { quorum: group.quorum, supporting: expiries.length, holds, withdrawn, expired, missing, until };
}

export function assess(plan: McpEvidencePlan, view: EvidenceView, checkpointAt: number, now: number) {
  const { policy } = plan;
  const group = (row: EvidenceGroup) => evaluateGroup(row, view, policy.maxAgeSeconds, now);
  const platform = group(policy.platform);
  const security = group(policy.security);
  const products = policy.products.map(row => ({ app: row.app, ...group(row) }));
  const required = [platform, security, ...products];
  const freshUntil = checkpointAt + policy.maxSilenceSeconds;
  const state = now >= freshUntil ? "stale" as const :
    required.some(r => r.holds) ? "hold" as const :
    required.some(r => r.until === null) ? "incomplete" as const : "current" as const;
  const until = state === "current" ? Math.min(freshUntil, ...required.map(r => r.until!)) : null;
  return { ok: state === "current", state, evaluatedAt: now, until, checkpointAt, freshUntil, platform, security, products };
}
