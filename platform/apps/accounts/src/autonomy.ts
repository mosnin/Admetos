import { z } from "zod";
import { ApprovalState } from "@admetos/contracts";

/**
 * The console's Autonomy report (`/orgs/<slug>/autonomy`, specs/console.md
 * "Autonomy"): what agents asked of the gateway and what that asked of
 * people. The numbers are the gateway's (apps/mcp/src/autonomy.ts); Accounts
 * asks for one org's report over a service binding to the gateway's
 * `AutonomyReports` entrypoint, after deciding the viewer may see it, and
 * renders what comes back. Nothing here writes or enforces anything.
 */

/** The gateway's entrypoint, as Accounts uses it. */
export interface AutonomySource {
  report(orgId: string, days: number): Promise<unknown>;
  /** The gateway's decision log (apps/mcp/src/decisions.ts). Older gateways have none: the pages say so. */
  decisions?(orgId: string, opts: { before?: string; limit?: number; waiting?: boolean }): Promise<unknown>;
  decision?(orgId: string, id: string): Promise<unknown>;
}

/** The periods the page offers, in days; the first is the default. */
export const AUTONOMY_PERIODS = [30, 7, 90] as const;

const Count = z.number().int().min(0);
const Share = z.number().min(0).max(1).nullable();
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What the gateway answers, checked: anything else is treated as the report being unavailable. */
export const AutonomyReport = z.object({
  orgId: z.string(),
  from: Day,
  to: Day,
  days: Count,
  calls: Count,
  changes: Count,
  decisions: z.object({ allowed: Count, denied: Count, held: Count, unavailable: Count }),
  askedPer1000: z.number().min(0).nullable(),
  asked: Count,
  targetedShare: Share,
  compensableShare: Share,
  approvals: z.object({
    answered: Count,
    lapsed: Count,
    median: z.string().max(60).nullable(),
    meanSeconds: Count.nullable(),
    buckets: z.array(z.object({ label: z.string().max(60), count: Count })).max(10),
  }),
  shadowHolds: Count,
  budget: z.object({ records: Count, sends: Count, deletes: Count }),
  agents: z
    .array(
      z.object({
        agentId: z.string().max(200),
        calls: Count,
        records: Count,
        sends: Count,
        deletes: Count,
        busiestDay: z.object({ day: Day, records: Count }).nullable(),
        daysOverBudget: Count,
        shadowHolds: Count,
      }),
    )
    .max(100),
});
export type AutonomyReport = z.infer<typeof AutonomyReport>;

/**
 * One org's report, or `undefined` when the gateway could not answer (down,
 * not configured, or an answer that is not a report). Never throws.
 */
export async function readAutonomy(source: AutonomySource, orgId: string, days: number): Promise<AutonomyReport | undefined> {
  try {
    const raw = await source.report(orgId, days);
    if (raw === null) return undefined;
    const parsed = AutonomyReport.safeParse(raw);
    if (!parsed.success || parsed.data.orgId !== orgId) throw new Error("the gateway answered something that is not this org's report");
    return parsed.data;
  } catch (err) {
    console.error("accounts: autonomy report failed", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/** The period asked for in `?days=`, if it is one the page offers; else the default. */
export function autonomyPeriod(raw: string | undefined): number {
  const n = Number(raw);
  return (AUTONOMY_PERIODS as readonly number[]).includes(n) ? n : AUTONOMY_PERIODS[0];
}

// ---- the decision log: held and refused calls (apps/mcp/src/decisions.ts) ----

const Text = (max: number) => z.string().max(max);

/** One logged decision, checked: the gateway's row, never its arguments. */
export const LoggedDecision = z.object({
  id: Text(200),
  orgId: Text(200),
  at: z.string().datetime(),
  principal: z.object({ kind: z.enum(["person", "agent"]), id: Text(200) }),
  app: Text(100),
  tool: Text(128),
  action: z.object({
    effect: Text(20),
    irreversible: z.boolean(),
    areas: z.array(Text(40)).max(10),
    declared: z.boolean(),
    target: Text(300).optional(),
    environment: Text(40).optional(),
  }),
  decision: z.enum(["deny", "require_approval", "unavailable"]),
  reasons: z.array(z.object({ code: Text(80), policy: Text(200).optional(), message: Text(500).optional() })).max(20),
  obligations: z.array(z.object({ count: z.number().int().min(1).max(5), approvers: z.array(Text(10)).max(2), role: z.literal("admin").optional(), team: Text(100).optional() })).max(10),
  argumentsHash: Text(80),
  traceId: Text(40),
  handle: Text(40).optional(),
  expiresAt: z.string().datetime().optional(),
  status: z.enum(["held", "running", "ran", "failed", "ended"]).optional(),
  endReason: Text(64).optional(),
  endedAt: z.string().datetime().optional(),
});
export type LoggedDecision = z.infer<typeof LoggedDecision>;

const DecisionDetail = z.object({ record: LoggedDecision, approval: ApprovalState.nullable().optional() });
export type DecisionDetail = z.infer<typeof DecisionDetail>;

/** What a read of the log came back with: rows, or why there are none to show. */
export type DecisionsRead = { rows: LoggedDecision[] } | { unavailable: true } | { notLogged: true };

/** One org's decisions, or why not. Rows for another org are dropped, never shown. Never throws. */
export async function readDecisions(source: AutonomySource, orgId: string, opts: { before?: string; limit?: number; waiting?: boolean }): Promise<DecisionsRead> {
  if (!source.decisions) return { notLogged: true };
  try {
    const raw = await source.decisions(orgId, opts);
    if (raw === null) return { notLogged: true };
    const parsed = z.array(LoggedDecision).max(200).safeParse(raw);
    if (!parsed.success) throw new Error("the gateway answered something that is not a decision list");
    return { rows: parsed.data.filter((r) => r.orgId === orgId) };
  } catch (err) {
    console.error("accounts: decision log failed", err instanceof Error ? err.message : err);
    return { unavailable: true };
  }
}

/** One decision in this org, with Govern's votes when it was held; undefined when there is none to show. */
export async function readDecision(source: AutonomySource, orgId: string, id: string): Promise<DecisionDetail | "unavailable" | undefined> {
  if (!source.decision) return undefined;
  try {
    const raw = await source.decision(orgId, id);
    if (raw === null) return undefined;
    const parsed = DecisionDetail.safeParse(raw);
    if (!parsed.success) throw new Error("the gateway answered something that is not a decision");
    if (parsed.data.record.orgId !== orgId || (parsed.data.approval && parsed.data.approval.orgId !== orgId)) return undefined;
    return parsed.data;
  } catch (err) {
    console.error("accounts: decision read failed", err instanceof Error ? err.message : err);
    return "unavailable";
  }
}
