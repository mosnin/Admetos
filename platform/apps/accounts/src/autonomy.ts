import { z } from "zod";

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
