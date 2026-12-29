import { z } from "zod";
import { AgentId, Slug } from "./ids.js";
import { CREDENTIAL_AREAS, MandateId, ToolName, type PolicyRequest } from "./policy.js";

/**
 * Mandates (ADR 0031, first slice in ADR 0040): an envelope of calls an org
 * admin approved once, for one agent, one app and a few of its tools, under a
 * budget and until a date. A mandate is Govern's record; the gateway only
 * passes on the id an agent names (`PolicyContext.mandate`), and Govern
 * decides whether it covers the call. Covering lifts
 * `floor.irreversible_two_agents` and `taint.untrusted_input` for that call,
 * and nothing else.
 */

export const MANDATE_VERSION = 1;
/** The longest a mandate may last from its grant (ADR 0031 decision 1). */
export const MANDATE_MAX_SECONDS = 30 * 86_400;
/** Most tools one mandate may name. */
export const MANDATE_MAX_TOOLS = 20;
/** Most bytes of Cedar a mandate's constraints may hold. */
export const MANDATE_MAX_CONSTRAINT_BYTES = 4000;

export function mandateUrn(id: MandateId): string {
  return `urn:admetos:govern:mandate:${id}`;
}

const BudgetCount = z.number().int().min(1).max(1_000_000);

/** What a mandate may use, in total. At least one limit; a limit not set does not bound. */
export const MandateBudget = z
  .object({ calls: BudgetCount.optional(), records: BudgetCount.optional(), recipients: BudgetCount.optional(), credits: BudgetCount.optional() })
  .refine((b) => b.calls !== undefined || b.records !== undefined || b.recipients !== undefined || b.credits !== undefined, "at least one limit");
export type MandateBudget = z.infer<typeof MandateBudget>;

/** What a mandate has used so far: Govern's counters. */
export const MandateUse = z.object({
  calls: z.number().int().min(0),
  records: z.number().int().min(0),
  recipients: z.number().int().min(0),
  credits: z.number().int().min(0),
});
export type MandateUse = z.infer<typeof MandateUse>;
export const NO_USE: MandateUse = { calls: 0, records: 0, recipients: 0, credits: 0 };

const MandateTools = z
  .array(ToolName)
  .min(1)
  .max(MANDATE_MAX_TOOLS)
  .refine((t) => new Set(t).size === t.length, "each tool once");

export const MANDATE_STATUSES = ["granted", "revoked"] as const;

export const Mandate = z
  .object({
    version: z.literal(MANDATE_VERSION),
    id: MandateId,
    org: z.string().min(1).max(200),
    /** One agent, and the version it was granted to (ADR 0031 decision 9): Govern's provider and model, as `provider/model`. */
    grantee: z.object({ agent: AgentId, version: z.string().min(1).max(200) }),
    app: Slug,
    tools: MandateTools,
    /** A Cedar condition over `action` (its facts, effect, cardinality); empty means none. Checked by Govern. */
    constraints: z.string().max(MANDATE_MAX_CONSTRAINT_BYTES),
    budget: MandateBudget,
    purpose: z.string().min(1).max(200),
    grantedAt: z.string().datetime(),
    /** At most `MANDATE_MAX_SECONDS` after the grant. */
    expiresAt: z.string().datetime(),
    /** Who granted it: a person's user id. */
    grantedBy: z.string().min(1).max(200),
    status: z.enum(MANDATE_STATUSES),
    revokedAt: z.string().datetime().optional(),
  })
  .refine((m) => Date.parse(m.expiresAt) > Date.parse(m.grantedAt), "expires after it is granted")
  .refine((m) => Date.parse(m.expiresAt) - Date.parse(m.grantedAt) <= MANDATE_MAX_SECONDS * 1000, "lasts at most 30 days")
  .refine((m) => (m.status === "revoked") === (m.revokedAt !== undefined), "revokedAt with revoked, and only with it");
export type Mandate = z.infer<typeof Mandate>;

/**
 * Every limit a mandate can fail, named in the `mandate.unusable` reason so an
 * agent knows whether to ask for a new mandate or for one call (ADR 0031
 * decision 7). `constraints` is Govern's to check (Cedar).
 */
export const MANDATE_LIMITS = [
  "unknown",
  "revoked",
  "expired",
  "grantee",
  "version_changed",
  "app",
  "tool",
  "credential_area",
  "billing",
  "production",
  "constraints",
  "budget.calls",
  "budget.records",
  "budget.recipients",
  "budget.credits",
  "cardinality_unknown",
] as const;
export type MandateLimit = (typeof MANDATE_LIMITS)[number];

/** Disqualifications visible from the verified action alone. */
export function mandateActionProblems(action: PolicyRequest["action"]): MandateLimit[] {
  const out: MandateLimit[] = [];
  if (action.areas.some(a => (CREDENTIAL_AREAS as readonly string[]).includes(a))) out.push("credential_area");
  // No metered credit budget exists in the current policy version.
  if (action.areas.includes("billing")) out.push("billing");
  if (action.environment === "production" && action.effect !== "read") out.push("production");
  return out;
}

/** What one covered call uses: one call, and the records and recipients its declared cardinality counts. */
export function mandateCost(req: Pick<PolicyRequest, "action">): MandateUse {
  return { calls: 1, records: req.action.cardinality?.records ?? 0, recipients: req.action.cardinality?.recipients ?? 0, credits: 0 };
}

/**
 * The limits `m` fails for this request, in the order above; empty when it
 * covers the call, constraints aside. Pure: `agentVersion` is the agent's
 * version at the decision point now, `used` the counters before this call.
 * A budget on records or recipients needs the tool's declared cardinality; a
 * call whose count could not be read fails closed.
 */
export function mandateProblems(
  m: Mandate,
  req: Pick<PolicyRequest, "principal" | "action" | "context">,
  opts: { agentVersion: string | undefined; used: MandateUse },
): MandateLimit[] {
  const out: MandateLimit[] = [];
  const at = Date.parse(req.context.at);
  const { action, principal } = req;
  if (m.status === "revoked") out.push("revoked");
  if (!(at >= Date.parse(m.grantedAt) && at < Date.parse(m.expiresAt))) out.push("expired");
  if (principal.kind !== "agent" || principal.id !== m.grantee.agent || principal.org.id !== m.org) out.push("grantee");
  else if (opts.agentVersion !== m.grantee.version) out.push("version_changed");
  if (action.app !== m.app) out.push("app");
  if (!m.tools.includes(action.tool)) out.push("tool");
  out.push(...mandateActionProblems(action));
  const cost = mandateCost(req);
  const card = action.cardinality ?? {};
  if (m.budget.calls !== undefined && opts.used.calls + cost.calls > m.budget.calls) out.push("budget.calls");
  if (m.budget.records !== undefined && card.records !== undefined && opts.used.records + cost.records > m.budget.records) out.push("budget.records");
  if (m.budget.recipients !== undefined && card.recipients !== undefined && opts.used.recipients + cost.recipients > m.budget.recipients) out.push("budget.recipients");
  if ((m.budget.records !== undefined && card.records === undefined) || (m.budget.recipients !== undefined && card.recipients === undefined)) out.push("cardinality_unknown");
  return out;
}

/** What an admin sends to grant a mandate (slice 1, ADR 0040: no calendar window, no credits). A grant on a held call takes the agent and app from the call. */
export const MandateGrant = z.object({
  grantee: z.object({ agent: AgentId }),
  app: Slug,
  tools: MandateTools,
  constraints: z.string().max(MANDATE_MAX_CONSTRAINT_BYTES).default(""),
  budget: MandateBudget.refine((b) => b.credits === undefined, "credits are not metered yet"),
  purpose: z.string().min(1).max(200),
  expiresAt: z.string().datetime(),
});
export type MandateGrant = z.infer<typeof MandateGrant>;

/**
 * The bus events Govern publishes about a mandate (ADR 0031 decision 8,
 * ADR 0040), subject `mandateUrn(id)`. Each is published once per mandate:
 * `granted` when an org admin grants it (through the API or on a held call),
 * `revoked` when it is revoked (by an org admin, or because the agent's
 * provider or model changed), `exhausted` when a call first used the last of
 * a budget limit.
 */
export const MANDATE_EVENT_TYPES = {
  granted: "com.admetos.govern.mandate.granted",
  revoked: "com.admetos.govern.mandate.revoked",
  exhausted: "com.admetos.govern.mandate.exhausted",
} as const;

export const MANDATE_REVOKE_REASONS = ["revoked", "version_changed"] as const;
export type MandateRevokeReason = (typeof MANDATE_REVOKE_REASONS)[number];

/**
 * The data of a mandate event: ids, the app and tool names, the budget and
 * what it has used, and the expiry. Never its constraints (they may name
 * customers), its purpose (free text) or who granted it. Strict, so a field
 * that would carry them is refused rather than passed on.
 */
export const MandateEventData = z
  .object({
    mandateId: MandateId,
    agentId: AgentId,
    app: Slug,
    tools: MandateTools,
    budget: MandateBudget,
    used: MandateUse,
    expiresAt: z.string().datetime(),
    /** On `revoked` only. */
    reason: z.enum(MANDATE_REVOKE_REASONS).optional(),
    /** On `exhausted` only: the limits it reached. */
    limits: z.array(z.enum(["calls", "records", "recipients", "credits"])).min(1).optional(),
    workspaceId: z.string().min(1).max(200).optional(),
    object: z.unknown().optional(),
    links: z.unknown().optional(),
  })
  .strict();
export type MandateEventData = z.infer<typeof MandateEventData>;
