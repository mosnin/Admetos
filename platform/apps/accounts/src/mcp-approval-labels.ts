import { McpChangeApproval, type McpApprovalMinimum } from "@admetos/contracts";

export function approvalCount(minimum?: McpApprovalMinimum) {
  if (!minimum) return "no added minimum";
  const total = minimum.people === 1 ? "1 person" : minimum.people + " people";
  if (!minimum.admins) return total;
  return total + " including " + (minimum.admins === 1 ? "1 admin" : minimum.admins + " admins");
}

export function approvalLabel(limit?: McpChangeApproval) {
  if (!limit) return "No extra approvers here";
  const regular = approvalCount(limit.changes), high = approvalCount(limit.irreversible);
  return regular === high ? "All changes · " + regular : "Writes · " + regular + ". Irreversible actions · " + high;
}

export function auditApproval(limit: unknown) {
  if (limit === undefined) return approvalLabel();
  const parsed = McpChangeApproval.safeParse(limit);
  return parsed.success ? approvalLabel(parsed.data) : "Unrecognized approval setting";
}
