import { freezeReview } from "./mcp-review-input.js";
import {
  MCP_TICKET_PLAN_VERSION, MCP_TICKET_PLAN_LIMIT, McpTicketPlanNames, type McpTicketPlanCheck,
  MCP_FIXED_INPUT_TOOLS, MCP_PREPARED_READ_VERSION, type McpReadBudgetCheck, parseMcpReadList, planMcpReadChecks,
  type McpPreparedReads, type McpReadPlan, type McpReadPrincipal,
} from "@admetos/contracts";
import { snapshotReadNames } from "./mcp-reads.js";

export type GatewayReadList = {
  token: string;
  signal: AbortSignal;
  /** Independently expected kind of caller. The file cannot select the connection. */
  principal: McpReadPrincipal;
  /** Reviewed Accounts text. Never an authorization or a source of tool arguments. */
  list: string;
};

type Observation = {
  name: string;
  /** Zero-based index into the plan. */
  group: number;
  state: "matches" | "changed" | "unavailable" | "schema_omitted" | "not_checked";
};

type Observations = {
  /** Canonical list order even if the check groups have a different order. */
  reads: Observation[];
  checkedGroups: number;
};

type Prepared = { complete: true; prepared: McpPreparedReads[] };
type Stopped = { complete: false; prepared?: never };

/** Complete reports are immutable and private to this review. */
export type GatewayReadListReport = Observations & { plan: McpReadPlan } & (Prepared | Stopped);

/** Whole-group debits only. Observations do not reserve a ticket. */
export type GatewayTicketListReport = Observations & {
  plan: Omit<McpReadPlan, "groups"> & { groups: { reads: string[]; includeReadBudget: true }[] };
  requireAllTickets: true;
} & (
  | (Prepared & { ticketMode: "per_tool" | "shared"; requiredGroup?: 2 | 3; ticketIssue?: never })
  | (Stopped & {
      ticketMode?: never;
      ticketIssue: "checks" | "unmetered" | "spent" | "insufficient" | "shared_split" | "mode_changed"
        | "group_incomplete" | "group_unavailable";
    })
);

/** A single decision for one exact plan. No independently reusable
 * prepared fragments or public count. The local index holds the guards. */
export type GatewayTicketPlanReport = Observations & {
  readCheck: 4;
  plan: { ticketReads: string[]; requests: 1; rateUnits: 2; productListings: number };
  requireAllTickets: true;
} & (
  | { complete: true; ticketMode: "per_tool" | "shared"; ticketIssue?: never }
  | { complete: false; ticketMode?: never; ticketIssue: "checks" | "unmetered" | "unavailable" }
);

type Report = GatewayReadListReport | GatewayTicketListReport;
type Reviewed = Report | GatewayTicketPlanReport;
type Input = Omit<GatewayReadList, "token">;

type Listed = Extract<McpPreparedReads["reads"][number], { state: "listed" }>;
const indexes = new WeakMap<Reviewed, Map<string, Listed>>();

/** Locally select 1–6 independent reads from one complete prepareReadList
 * result. Preserve caller order across check boundaries. The returned
 * copy carries the original guards. Execution still checks each one. */
export function selectPreparedReads(report: GatewayReadListReport, names: readonly string[]): McpPreparedReads {
  if (Object.hasOwn(report, "requireAllTickets")) throw new TypeError("Use reviewReadPlan for a ticket list");
  return selectGroupReads(report, names);
}

// Internal to the planner. Only that path preserves the debit condition.
export function selectGroupReads(report: Reviewed, names: readonly string[]): McpPreparedReads {
  const index = indexes.get(report);
  if (!index) throw new TypeError("Use the original complete read-list report from this SDK instance");
  const reads = snapshotReadNames(names).map(name => {
    const row = index.get(name);
    if (!row) throw new TypeError("Select only names in this reviewed list");
    return row;
  });
  return { readCheck: MCP_PREPARED_READ_VERSION, complete: true, reads: structuredClone(reads) };
}

export function snapshotTicketNames(input: readonly string[]) {
  const names = Array.isArray(input) && input.length <= MCP_TICKET_PLAN_LIMIT && McpTicketPlanNames.safeParse(input);
  if (!names || !names.success) throw new TypeError("Use seven to twelve distinct product read names");
  return names.data;
}

function sameAccess(row: Listed, principal: McpReadPrincipal, scopes: readonly string[]) {
  const required = row.details.requiredScopes;
  return !!row.details.principals?.includes(principal) && !!required && required.length === scopes.length &&
    [...required].sort().every((s, i) => s === scopes[i]);
}

export async function inspectTicketPlan({ list, principal, signal }: Input,
  inspect: (names: string[]) => Promise<McpTicketPlanCheck>): Promise<GatewayTicketPlanReport> {
  signal.throwIfAborted();
  const parsed = parseMcpReadList(list);
  if (!parsed || principal !== parsed.principal) throw new TypeError("Invalid read list for this caller");
  const ticketReads = snapshotTicketNames(parsed.rows.map(row => row.name));
  const { productListings } = planMcpReadChecks(ticketReads);
  const result = await inspect(ticketReads);
  signal.throwIfAborted();
  const index = new Map<string, Listed>();
  const reads = result.reads.map((row, i): Observation => {
    const { name, scopes } = parsed.rows[i]!;
    if (name !== row.name) throw new Error("Unexpected read order");
    if (row.state !== "listed") return { name, group: 0, state: row.state };
    if (!sameAccess(row, principal, scopes)) return { name, group: 0, state: "changed" };
    index.set(name, row);
    return { name, group: 0, state: "matches" };
  });
  const base = { reads, checkedGroups: 1, readCheck: MCP_TICKET_PLAN_VERSION, requireAllTickets: true,
    plan: { ticketReads, requests: 1, rateUnits: 2, productListings } } as const;
  const { mode } = result;
  if (index.size !== ticketReads.length || !result.complete || !result.fits || mode === "no_ticket_limit") {
    const ticketIssue = index.size !== ticketReads.length || !result.complete ? "checks" :
      mode === "no_ticket_limit" ? "unmetered" : "unavailable";
    return freezeReview<GatewayTicketPlanReport>({ ...base, complete: false, ticketIssue });
  }
  const report = freezeReview<GatewayTicketPlanReport>({ ...base, complete: true, ticketMode: mode });
  indexes.set(report, index);
  return report;
}

/** Strictly parse the entire proposal before the first await, including
 * OAuth refresh. No execution, retry, reordering of actions or authority
 * derived from the proposed scopes. A gap withholds all prepared groups. */
export function inspectReadList(input: Input, prepare: (names: string[]) => Promise<McpPreparedReads>): Promise<GatewayReadListReport>;
export function inspectReadList(input: Input, prepare: (names: string[]) => Promise<McpReadBudgetCheck>,
  requireAllTickets: true): Promise<GatewayTicketListReport>;
export async function inspectReadList({ list, principal, signal }: Input,
  prepare: (names: string[]) => Promise<McpPreparedReads | McpReadBudgetCheck>, requireAllTickets = false): Promise<Report> {
  signal.throwIfAborted();
  const parsed = parseMcpReadList(list);
  if (!parsed || principal !== parsed.principal) throw new TypeError("Invalid read list for this caller");
  if (requireAllTickets && (parsed.rows.length < 2 || parsed.rows.length > MCP_FIXED_INPUT_TOOLS)) {
    throw new TypeError(`A ticket plan requires 2 to ${MCP_FIXED_INPUT_TOOLS} distinct reads`);
  }
  const plan = planMcpReadChecks(parsed.rows.map(row => row.name));
  const tickets = requireAllTickets ? {
    requireAllTickets: true as const,
    plan: { ...plan, groups: plan.groups.map(({ reads }) => ({ reads, includeReadBudget: true as const })) },
  } : undefined;
  let ticketMode: GatewayTicketListReport["ticketMode"];
  let requiredGroup: 2 | 3 | undefined;
  const expected = new Map(parsed.rows.map(row => [row.name, row.scopes]));
  const observations = new Map<string, Observation>();
  for (const [group, { reads }] of plan.groups.entries()) {
    for (const name of reads) observations.set(name, { name, group, state: "not_checked" });
  }
  const reads = parsed.rows.map(row => observations.get(row.name)!);
  const prepared: McpPreparedReads[] = [];
  const index = new Map<string, Listed>();
  const seen = new Set<string>();
  function stop(ticketIssue: NonNullable<GatewayTicketListReport["ticketIssue"]>): Report {
    const result = { complete: false as const, reads, checkedGroups: prepared.length + 1 };
    return tickets ? freezeReview({ ...result, ...tickets, ticketIssue }) : { ...result, plan };
  }
  for (const names of plan.groups) {
    signal.throwIfAborted();
    const checked = await prepare(names.reads);
    signal.throwIfAborted();
    let matches = true;
    for (const row of checked.reads) {
      const slot = observations.get(row.name)!;
      if (row.state !== "listed") {
        slot.state = row.state;
        matches = false;
        continue;
      }
      if (seen.has(row.ifReadMatches)) throw new Error("Repeated conditional read value");
      seen.add(row.ifReadMatches);
      const scopes = expected.get(row.name)!;
      if (!sameAccess(row, principal, scopes)) {
        slot.state = "changed";
        matches = false;
      } else {
        slot.state = "matches";
        index.set(row.name, row);
      }
    }
    if (!matches || !checked.complete) return stop("checks");
    if (checked.readCheck === MCP_PREPARED_READ_VERSION) {
      if (tickets) throw new Error("Missing ticket check");
      prepared.push(checked);
      continue;
    }
    if (!tickets) throw new Error("Unexpected ticket check");
    const { mode } = checked.budget;
    if (ticketMode && mode !== ticketMode) return stop("mode_changed");
    if (mode === "no_ticket_limit") return stop("unmetered");
    if (checked.budget.mode === "per_tool" && checked.budget.requiredGroup !== undefined) {
      if (checked.budget.requiredGroup !== reads.length) return stop("group_incomplete");
      if (checked.groupUnavailable) return stop("group_unavailable");
      requiredGroup = checked.budget.requiredGroup;
    }
    if (!checked.fits) return stop(mode === "shared" ? "insufficient" : "spent");
    // Multiple saturated projections can all describe the same shared
    // tickets. Only per-tool checks compose over disjoint canonical names.
    if (mode === "shared" && plan.groups.length > 1) return stop("shared_split");
    ticketMode = mode;
    prepared.push({ readCheck: MCP_PREPARED_READ_VERSION, complete: true, reads: checked.reads });
  }
  const result = { complete: true as const, reads, checkedGroups: prepared.length, prepared };
  let report: Report;
  if (tickets) {
    if (!ticketMode) throw new Error("Missing ticket budget");
    report = freezeReview({ ...result, ...tickets, ticketMode, ...(requiredGroup && { requiredGroup }) });
  } else {
    report = freezeReview({ ...result, plan });
  }
  indexes.set(report, index);
  return report;
}
