import * as z from "zod";
import { ApprovalHandle } from "./approvals.js";
import { WEB_APP } from "./manifest.js";
import { MAX_SLUG_LENGTH } from "./placement.js";
import { Sha256Ref, TraceId } from "./policy.js";
import { QualifiedToolName } from "./qualified-call.js";

/** Only the gateway can issue a status on an explicit admetos_approval call. */
export const MCP_APPROVAL_META = "com.admetos/approval-status";

const Base = z.strictObject({
  observationVersion: z.literal(1),
  id: ApprovalHandle,
  tool: QualifiedToolName.meta({
    pattern: `^[a-z][a-z0-9-]{0,${MAX_SLUG_LENGTH - 2}}[a-z0-9]_[A-Za-z0-9_.-]{1,128}$`,
    not: { pattern: `^${WEB_APP}_` },
  }),
  argumentsHash: Sha256Ref,
  traceId: TraceId,
  expiresAt: z.string().datetime(),
});

/**
 * A point-in-time read of the gateway's waitpoint. No caller input, product
 * content, free text, voter identities or credential material belongs here.
 * A positive vote count does not determine eligibility. Only a fresh policy
 * decision at explicit resume can permit a run. An interrupted call may
 * already have had its effect.
 */
export const ApprovalObservation = z.discriminatedUnion("status", [
  Base.extend({
    status: z.enum(["pending", "approved"]),
    approvals: z.strictObject({
      given: z.number().int().min(0).max(50),
      needed: z.array(z.strictObject({
        count: z.number().int().min(1).max(5),
        approvers: z.array(z.enum(["person", "agent"])).min(1).max(2),
        role: z.literal("admin").optional(),
      })).min(1).max(10),
    }),
  }),
  Base.extend({
    status: z.enum(["executed", "failed"]),
    resultHash: Sha256Ref,
    resultKept: z.boolean(),
  }),
  Base.extend({
    status: z.enum([
      "running", "interrupted", "denied", "expired", "policy_denied", "policy_changed",
      "app_unavailable", "ended", "mismatch", "unknown", "unavailable",
    ]),
  }),
]);
export type ApprovalObservation = z.infer<typeof ApprovalObservation>;
