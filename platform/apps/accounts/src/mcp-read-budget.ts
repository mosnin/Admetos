import {
  MCP_TICKET_PLAN_MIN, MCP_TICKET_PLAN_LIMIT, type McpTicketPlanDecision,
  isMcpReadGroupWidth, MCP_FIXED_INPUT_TOOLS, MCP_READ_CHECK_LIMIT, MCP_READ_GRANT_MAX, type McpAccess, type McpReadBudget,
} from "@admetos/contracts";
import { consentTicketUsage } from "./mcp-ticket-receipt.js";
import { spentReadTickets } from "./mcp-read-slots.js";

export type KeyUsage = { mask: number | null; used: number };
export type ReadLedger =
  | { kind: "key"; usage?: KeyUsage }
  | { kind: "agent"; mask?: number }
  | { kind: "oauth"; slots?: string | null };

function invalid(): never { throw Error("Unconfirmed read budget"); }

type Access = Pick<McpAccess, "fixedInputs" | "fixedReadPosition" | "perToolKey" | "perToolRun" | "readGrantLimit" | "consentTickets">;

export function readBudget(access: Access, visible: readonly string[], ledger?: ReadLedger): McpReadBudget {
  if (visible.length > MCP_READ_CHECK_LIMIT) invalid();
  return inspect(access, visible, ledger);
}

/** Never compose several capped counters. Observe the entire selection at
 * the same instant and discard amounts and individual ticket positions. */
export function ticketPlanDecision(
  access: Access, visible: readonly string[], width: number, ledger?: ReadLedger,
): McpTicketPlanDecision {
  if (!Number.isInteger(width) || width < MCP_TICKET_PLAN_MIN || width > MCP_TICKET_PLAN_LIMIT ||
      visible.length > width) invalid();
  const budget = inspect(access, visible, ledger);
  const fits = visible.length === width && (budget.mode === "shared" ? budget.available === width :
    budget.mode === "per_tool" && !budget.spent.length && budget.requiredGroup === undefined);
  return { mode: budget.mode, fits };
}

/** The issuer has already authorized each name against this same
 * snapshot. No subsequent SQL or grant. A missing counter is never
 * interpreted as an unused ticket. Project onto original positions,
 * regardless of how many earlier entries have since been hidden. */
function inspect(access: Access, visible: readonly string[], ledger?: ReadLedger): McpReadBudget {
  const limit = access.readGrantLimit;
  const together = access.fixedInputs?.issueTogether;
  if (together && (!ledger || (ledger.kind === "key" && !access.perToolKey))) invalid();
  if (new Set(visible).size !== visible.length ||
      !!access.consentTickets !== (ledger?.kind === "oauth") ||
      !!access.perToolRun !== (ledger?.kind === "agent") ||
      (limit !== undefined) !== (ledger?.kind === "key") ||
      (access.perToolKey && ledger?.kind !== "key")) invalid();
  if (!ledger) return { mode: "no_ticket_limit" };
  const width = access.fixedInputs?.hashes.length;
  if (width !== undefined && (width < 1 || width > MCP_FIXED_INPUT_TOOLS)) invalid();
  let spent: (index: number) => boolean;
  if (ledger.kind === "key") {
    const usage = ledger.usage;
    if (!usage || limit === undefined || !Number.isSafeInteger(limit) || limit < 1 ||
        limit > MCP_READ_GRANT_MAX || !Number.isSafeInteger(usage.used) || usage.used < 0 || usage.used > limit) invalid();
    if (!access.perToolKey) {
      if (usage.mask !== null) invalid();
      return { mode: "shared", available: Math.min(visible.length, limit - usage.used) };
    }
    if (limit !== width || usage.mask === null) invalid();
    const used = spentReadTickets(usage.mask, limit, usage.used);
    spent = i => used.includes(i + 1);
  } else if (ledger.kind === "oauth") {
    if (!width) invalid();
    const used = consentTicketUsage(width, ledger.slots).spent;
    spent = i => used.includes(i + 1);
  } else {
    const mask = ledger.mask;
    if (!width || mask === undefined || !Number.isSafeInteger(mask) || mask < 0 || mask >= 2 ** width) invalid();
    spent = i => !!(mask & (1 << i));
  }
  if (!width) invalid();
  const seen = new Set<number>();
  const used = visible.filter(name => {
    const index = access.fixedReadPosition(name);
    if (!Number.isSafeInteger(index) || index < 0 || index >= width || seen.has(index)) invalid();
    seen.add(index);
    return spent(index);
  });
  if (!together) return { mode: "per_tool", spent: used };
  if (!isMcpReadGroupWidth(width)) invalid();
  return { mode: "per_tool", spent: used, requiredGroup: visible.length === width ? width : "incomplete" };
}
