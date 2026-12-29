import { z } from "zod";
import { isIrreversibleEffect, Sha256Ref, type ToolPolicyDeclaration } from "./policy.js";

/** The admins are a subset of people. A person can count once in each
 * applicable minimum. Zero total is represented only by absence. */
export const McpApprovalMinimum = z.strictObject({
  people: z.number().int().min(1).max(5),
  admins: z.number().int().min(0).max(5),
}).refine(v => v.admins <= v.people);
export type McpApprovalMinimum = z.infer<typeof McpApprovalMinimum>;

function lower(a?: McpApprovalMinimum, b?: McpApprovalMinimum) {
  return !!a && (!b || b.people < a.people || b.admins < a.admins);
}

/** Higher risk can only increase the requirement. Keep both explicit
 * when all writes need people so every valid policy has one encoding. */
export const McpChangeApproval = z.strictObject({
  changes: McpApprovalMinimum.optional(),
  irreversible: McpApprovalMinimum,
}).refine(v => !lower(v.changes, v.irreversible));
export type McpChangeApproval = z.infer<typeof McpChangeApproval>;

export function relaxesMcpApproval(before?: McpChangeApproval, after?: McpChangeApproval) {
  return lower(before?.changes, after?.changes) || lower(before?.irreversible, after?.irreversible);
}

function maximum(a: McpApprovalMinimum | undefined, b: McpApprovalMinimum) {
  return { people: Math.max(a?.people ?? 0, b.people), admins: Math.max(a?.admins ?? 0, b.admins) };
}

/** Least upper bound on the four counts, independent of application
 * order and repetition. A missing level contributes no new constraint. */
export function combineMcpApprovals(boundaries: readonly { changeApproval?: McpChangeApproval }[]): McpChangeApproval | undefined {
  let changes: McpApprovalMinimum | undefined, irreversible: McpApprovalMinimum | undefined;
  for (const { changeApproval: limit } of boundaries) {
    if (!limit) continue;
    if (limit.changes) changes = maximum(changes, limit.changes);
    irreversible = maximum(irreversible, limit.irreversible);
  }
  return irreversible && { ...(changes && { changes }), irreversible };
}

export function mcpApprovalFor(
  approval: McpChangeApproval | undefined, tool: Pick<ToolPolicyDeclaration, "effect" | "irreversible">,
) {
  if (!approval || tool.effect === "read") return;
  return tool.irreversible || isIrreversibleEffect(tool.effect) ? approval.irreversible : approval.changes;
}

/** Gateway attestation for one held change, carried only on the private
 * exchange. No handle, votes, teams or product arguments. The first
 * required admins retain that role both on the vote and at issuance. */
export const McpApprovalWitness = z.strictObject({
  reference: Sha256Ref,
  expiresAt: z.number().int().positive().max(253402300799),
  admins: z.number().int().min(0).max(5),
  people: z.array(z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/)).min(1).max(5),
}).refine(v => v.admins <= v.people.length && new Set(v.people).size === v.people.length &&
  v.people.every((id, i) => i === 0 || i === v.admins || v.people[i - 1]! < id));
export type McpApprovalWitness = z.infer<typeof McpApprovalWitness>;

export function matchesMcpApproval(minimum?: McpApprovalMinimum, witness?: McpApprovalWitness) {
  return minimum === undefined ? witness === undefined : !!witness &&
    minimum.people === witness.people.length && minimum.admins === witness.admins &&
    McpApprovalWitness.safeParse(witness).success;
}
