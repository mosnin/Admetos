/**
 * The operational stream is for aggregate service health. Identifiers,
 * record references, receipts and detailed reasons belong in the separate
 * access-controlled audit stores. This module has no Worker dependencies
 * so offline readers can apply the same projection to imported records.
 */
type Fields = Readonly<Record<string, unknown>>;
type Summary = Record<string, string | number | boolean>;
export const MCP_LOG_SCHEMA = "admetos.mcp.telemetry/v1";

export const gatewayEvents = [
  "mcp.app_unavailable", "mcp.approvals_unavailable", "mcp.budget_shadow", "mcp.call_compensated",
  "mcp.call_held", "mcp.call_indeterminate", "mcp.compensation_conflict", "mcp.compensation_held",
  "mcp.compensation_refused", "mcp.compensation_unresolved", "mcp.decisions_dropped", "mcp.decisions_unavailable",
  "mcp.destination_disabled", "mcp.event_abandoned", "mcp.event_published", "mcp.event_unpublished", "mcp.graph_unavailable", "mcp.inconsistent_grant",
  "mcp.held_call_ended", "mcp.held_call_late", "mcp.held_call_ran", "mcp.hold_unavailable",
  "mcp.journal_unavailable", "mcp.journaled", "mcp.meters_dropped", "mcp.meters_unavailable",
  "mcp.operation_checked", "mcp.operation_duplicate", "mcp.operation_unacknowledged", "mcp.operation_unavailable",
  "mcp.policy_decision", "mcp.policy_mismatch", "mcp.policy_unavailable", "mcp.rate_limited", "mcp.ratelimit_unavailable",
  "mcp.registration_incomplete", "mcp.request_failed", "mcp.result_scrubbed", "mcp.taint_unrecorded",
  "mcp.tool_name_unlisted", "mcp.waitpoint_unavailable", "mcp.other",
] as const;

export const gatewayOperations = [
  "guide_list", "guide_read", "prompt_get", "list_all", "list_core", "product_call", "approval_status", "discover", "initialize", "ping", "unknown",
  "admetos_search", "admetos_describe", "admetos_read", "admetos_read_group", "admetos_change", "admetos_call", "admetos_object", "admetos_related",
  "admetos_brief", "admetos_fitness", "admetos_approval", "admetos_undo",
] as const;

const policy = ["allow", "deny", "require_approval", "unavailable"];
const admission = ["start", "submitted", "complete", "conflict", "unavailable"];
const assessment = ["unavailable", "no_record", "one_record", "conflict", "acknowledged",
  "product_acknowledged", "gateway_acknowledged", "unresolved"];
const kinds = ["person", "agent"];
const requestLabels = {
  "admetos.mcp.protocol": ["legacy", "stateless"],
  "admetos.mcp.principal": kinds,
  "admetos.mcp.operation": gatewayOperations,
  "admetos.mcp.outcome": ["rpc_error", "tool_error", "result", "directory_error", "gateway_error", "not_found"],
  "admetos.mcp.policy": policy,
  "admetos.mcp.reservation": admission,
  "admetos.mcp.recovery": assessment,
};
const eventLabels = {
  event: gatewayEvents, principal: kinds, effect: ["read", "write", "destructive", "external"],
  class: ["unauthenticated", "list", "call"], limit: ["address", "principal", "org"],
  op: ["tools/list", "tools/call", "get", "report", "object", "related", "token", "fitness", "brief", "add", "prune"],
  outcome: [...admission, "failed", "executed", "compensated", "refused", "expired", "cancelled", "denied"],
  decision: policy, assessment, failed: ["open", "closed"],
};
export const requestCounts = [
  "admetos.catalog.hits", "admetos.catalog.joined", "admetos.catalog.loads", "admetos.catalog.busy",
  "admetos.catalog.bytes", "admetos.catalog.pressure", "admetos.catalog.waves", "admetos.catalog.apps", "admetos.catalog.windows",
  "admetos.catalog.tools", "admetos.catalog.unavailable", "admetos.search.matches", "admetos.search.returned",
  "admetos.scrubbed",
] as const;

// Project known keys rather than redacting arbitrary JSON. Never traverse a
// nested object, call toString on input, or pass unexpected fields through.
function projector(labels: Record<string, readonly string[]>, counts: readonly string[], flags: readonly string[]) {
  const allowed = Object.entries(labels).map(([key, list]) => [key, new Set(list)] as const);
  return (input: Fields): Summary => {
    const output: Summary = { schema: MCP_LOG_SCHEMA };
    for (const [key, values] of allowed) {
      const value = input[key];
      if (typeof value === "string" && values.has(value)) output[key] = value;
    }
    for (const key of counts) {
      const value = input[key];
      if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2_147_483_647) output[key] = value;
    }
    for (const key of flags) {
      const value = input[key];
      if (typeof value === "boolean") output[key] = value;
    }
    return output;
  };
}

export const requestFields = projector(requestLabels, requestCounts, ["admetos.catalog.more"]);
export const gatewayCauses = ["definition_mismatch", "deadline", "capacity", "size", "other"] as const;
const event = projector(eventLabels, ["count", "rows", "deltas", "retryAfter", "attempts"], ["enforced", "compensable", "precondition"]);
export function eventFields(input: Fields) {
  const out = event(input);
  out.event ??= "mcp.other";
  // Error strings from products are untrusted. Only exact local matches
  // are useful as coarse diagnostics. They must never confer authority.
  switch (input.reason) {
    case undefined: break;
    case "Product definition differs from its review": out.cause = "definition_mismatch"; break;
    case "timed out": out.cause = "deadline"; break;
    case "catalog busy": out.cause = "capacity"; break;
    case "catalog byte limit":
    case "tool listing too large":
    case "response too large": out.cause = "size"; break;
    default: out.cause = "other";
  }
  return out;
}
