import * as z from "zod";
import {
  Autonomy, ChangeProposal, ModelRoute, PAUSE_REASONS, RESIDENT_STATES, ResidentBudget,
  ResidentId, ResidentOwner, ResidentSkill, TURN_OUTCOMES, TiersUsage, Wake, residentUrn,
  type ResidentSkillProposalView, type ResidentTurnView, type ResidentView,
} from "@admetos/contracts";

// Project the wire result through the public view. Never infer membership or
// managerial privileges from the optional fields returned by this endpoint.
const count = z.number().int().nonnegative();
const text = z.string();
export const resident = z.object({
  id: ResidentId, urn: text, name: text, owner: ResidentOwner, state: z.enum(RESIDENT_STATES),
  pauseReason: z.enum(PAUSE_REASONS).optional(), autonomy: Autonomy, model: ModelRoute,
  wakes: Wake.array(), budget: ResidentBudget, tools: text.array(), version: count.positive(),
  health: z.enum(["ok", "degraded", "failing", "unknown"]),
  usage: z.object({ day: text, turnsToday: count, microsToday: count, month: text, microsMonth: count, tiers: TiersUsage.optional() }),
  triage: ModelRoute.optional(), reflect: z.boolean().optional(),
  skills: z.array(z.object({ name: text, description: text, body: text.optional() })).optional(),
  proposals: count.optional(), lastActiveAt: text.optional(), nextWakeAt: text.optional(), agentId: text.optional(),
  pending: count, running: z.boolean(),
  asking: z.object({ question: text, to: text, expiresAt: text }).optional(),
  instructions: text.optional(), memory: text.optional(),
}).refine((view) => residentUrn(view.id) === view.urn) satisfies z.ZodType<ResidentView>;

export const turn = z.object({
  turn: z.object({
    id: text, wake: text, wakes: z.array(z.object({ key: text, kind: text })).optional(),
    state: z.enum(["running", ...TURN_OUTCOMES]), steps: count, toolCalls: count, micros: count,
    startedAt: count, endedAt: count.optional(), traceId: text, note: text.optional(),
  }),
  effects: z.array(z.object({
    key: text, tool: text, state: z.enum(["sending", "done", "failed", "indeterminate", "proposed"]), at: count,
  })),
}) satisfies z.ZodType<ResidentTurnView>;

export const offer = z.object({
  proposal: ChangeProposal, skill: ResidentSkill, skillMd: text, tainted: z.boolean(), turn: text,
}) satisfies z.ZodType<ResidentSkillProposalView>;
