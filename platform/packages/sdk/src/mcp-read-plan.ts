import {
  MCP_READ_GROUP_ARGUMENT_BYTES, MCP_READ_LIST_LIMIT, planMcpReadRuns,
  type McpReadGroup, type McpReadRunCost, type McpReadRunLimits, type McpReadGroupOutcome,
  type McpReadSchedule, type McpSearchDetails, type TaintLabel,
} from "@admetos/contracts";
import { snapshotReadGroup, type GatewayReadGroup } from "./mcp-read-group.js";
import { selectGroupReads, type GatewayReadListReport, type GatewayTicketListReport, type GatewayTicketPlanReport } from "./mcp-read-list.js";
import { dense, fields, json, own, freezeReview } from "./mcp-review-input.js";
import type { GatewayRead } from "./mcp-reads.js";

export interface GatewayReadReview {
  /** Original complete prepareReadList, prepareTicketList or prepareTicketPlan on this connection. */
  report: GatewayReadListReport | GatewayTicketListReport | GatewayTicketPlanReport;
  /** Reject ordinary reports. A ticket report always enforces this condition. */
  requireAllTickets?: true;
  /** Independent, freely reorderable reads of one provenance and purpose. */
  reads: readonly GatewayRead[];
  /** Default no mixed groups and one group at a time. */
  limits?: McpReadRunLimits;
  /** Default fewest requests. Choosing waves can increase request and listing counts. */
  priority?: "requests" | "waves";
  /** Restrict choices to this exact request count. */
  requests?: number;
  untrustedInput?: TaintLabel;
}

/** Private local preview. References are zero-based. No grant or token. */
export interface GatewayReadPlan extends McpReadRunCost, McpReadSchedule {
  version: 1;
  /** Each group separately requires a whole-group ticket debit. */
  requireAllTickets?: true;
  ticketMode?: GatewayTicketListReport["ticketMode"];
  /** This exact group is mandatory in the issuer's approved instructions. */
  requiredGroup?: 2 | 3;
  /** Original input order. */
  reads: {
    name: string;
    arguments: Record<string, unknown>;
    group: number;
    requiredScopes: string[];
    output: McpSearchDetails["output"];
    areas: McpSearchDetails["areas"];
  }[];
  groups: { wave: number; reads: number[] }[];
  untrustedInput?: TaintLabel;
}

export interface GatewayReadRun {
  token: string;
  signal: AbortSignal;
  plan: GatewayReadPlan;
}

type Missing = "not_started" | "unconfirmed" | "receipt_conflict";
type Resolution = McpReadGroup | { status: Missing };

export interface GatewayReadRunReport {
  status: "complete" | "stopped" | "cancelled";
  complete: boolean;
  /** Started locally. These counters do not imply delivery or grant charges. */
  wavesStarted: number;
  requestsStarted: number;
  readsStarted: number;
  successes: number;
  /** Each slot corresponds to the same group in the reviewed plan. */
  groups: Resolution[];
  /** In original input order. Product data and labels stay in groups. */
  reads: { name: string; group: number; state: McpReadGroupOutcome["state"] | "refused" | Missing; receipt?: string }[];
}

type Dispatch = Omit<GatewayReadGroup, "token">;

function invalid() {
  return new TypeError("Use this connection's complete review, plain JSON reads and feasible limits");
}

function arrange(input: GatewayReadReview) {
  const { report, reads, requests, limits = {}, priority = "requests", untrustedInput } = input;
  if (!Array.isArray(reads) || reads.length < 2 || reads.length > MCP_READ_LIST_LIMIT ||
      (priority !== "requests" && priority !== "waves")) throw invalid();
  const ticketed = Object.hasOwn(report, "requireAllTickets");
  if (Object.hasOwn(input, "requireAllTickets") && (!ticketed || input.requireAllTickets !== true)) throw invalid();
  const debit = ticketed ? { requireAllTickets: true as const } : {};
  const requiredGroup = ticketed && "requiredGroup" in report ? report.requiredGroup : undefined;
  if (requiredGroup !== undefined && reads.length !== requiredGroup) throw invalid();
  // The one-bit decision applies to precisely this set. The scheduler
  // rejects duplicate names and selectGroupReads rejects substitutions.
  if ("readCheck" in report && reads.length !== report.reads.length) throw invalid();
  const ticket = ticketed && "ticketMode" in report
    ? { ticketMode: report.ticketMode, ...(requiredGroup && { requiredGroup }) } : {};
  const count = dense(reads);
  const items = Array.from({ length: count }, (_, i) => {
    const { name, arguments: args = {} } = fields(own(reads, i) as GatewayRead, ["name", "arguments"]);
    if (typeof name !== "string") throw invalid();
    return { name, arguments: json(args, MCP_READ_GROUP_ARGUMENT_BYTES) };
  });
  const label = untrustedInput === undefined ? {} : { untrustedInput: json(untrustedInput, MCP_READ_GROUP_ARGUMENT_BYTES) };
  const plans = planMcpReadRuns(items.map(r => r.name), limits)
    .filter(p => requests === undefined || p.requests === requests);
  if (priority === "waves") plans.sort((a, b) => a.waveCount - b.waveCount);
  const choice = plans[0];
  if (!choice) throw invalid();
  const { groups, ...schedule } = choice;
  const index = new Map(items.map((r, i) => [r.name, i]));
  const waves: number[] = [];
  schedule.waves.forEach((wave, i) => wave.groups.forEach(g => { waves[g] = i; }));
  const preview: GatewayReadPlan = { version: 1, ...schedule, reads: [], groups: [], ...debit, ...ticket };
  const signal = new AbortController().signal;
  const dispatch = groups.map(({ names }, group) => {
    const positions = names.map(name => index.get(name)!);
    const prepared = selectGroupReads(report, names);
    const snapshot = snapshotReadGroup({ ...debit, signal, prepared, reads: positions.map(i => items[i]!), ...label });
    preview.groups.push({ wave: waves[group]!, reads: positions });
    if (snapshot.untrustedInput) preview.untrustedInput = snapshot.untrustedInput;
    for (const [i, read] of snapshot.reads.entries()) {
      const row = prepared.reads[i]!;
      if (row.state !== "listed" || !row.details.requiredScopes) throw invalid();
      const { requiredScopes, output, areas } = row.details;
      preview.reads[positions[i]!] = { name: read.name, arguments: read.arguments!, group, requiredScopes, output, areas };
    }
    return snapshot;
  });
  return { preview: freezeReview(preview), dispatch };
}

async function execute(plan: GatewayReadPlan, dispatch: Dispatch[], signal: AbortSignal,
  send: (args: Dispatch) => Promise<McpReadGroup>): Promise<GatewayReadRunReport> {
  const groups = Array.from({ length: plan.requests }, (): Resolution => ({ status: "not_started" }));
  const receipts = new Map<string, number>();
  let wavesStarted = 0, requestsStarted = 0, readsStarted = 0;
  for (const wave of plan.waves) {
    if (signal.aborted) break;
    wavesStarted++;
    requestsStarted += wave.groups.length;
    readsStarted += wave.reads;
    const settled = await Promise.allSettled(wave.groups.map(async g => send({ ...dispatch[g]!, signal })));
    let stop = false;
    for (const [i, result] of settled.entries()) {
      const g = wave.groups[i]!;
      if (result.status === "rejected") {
        groups[g] = { status: "unconfirmed" };
        stop = true;
        continue;
      }
      const reply = result.value;
      groups[g] = reply;
      if (!reply.complete) stop = true;
      if (reply.status !== "returned") continue;
      for (const { receipt } of reply.outcomes) {
        const prior = receipts.get(receipt);
        if (prior === undefined) receipts.set(receipt, g);
        else {
          // Keep no product data from either ambiguous reply. Include
          // earlier waves in the check before exposing any result.
          groups[g] = groups[prior] = { status: "receipt_conflict" };
          stop = true;
        }
      }
    }
    if (stop) break;
  }
  const reads = plan.reads.map(({ name, group }, i) => {
    const result = groups[group]!;
    if (result.status !== "returned") return { name, group, state: result.status };
    const { state, receipt } = result.outcomes[plan.groups[group]!.reads.indexOf(i)]!;
    return { name, group, state, receipt };
  });
  const successes = reads.filter(r => r.state === "success").length;
  const complete = successes === reads.length;
  return freezeReview<GatewayReadRunReport>({
    status: complete ? "complete" : signal.aborted ? "cancelled" : "stopped", complete,
    wavesStarted, requestsStarted, readsStarted, successes, groups, reads,
  });
}

/** Instance-local provenance and consumption. Neither map owns a strong
 * reference to a report or plan. No credentials enter either map. */
export function createReadPlanScope() {
  const reviews = new WeakSet<GatewayReadReview["report"]>();
  const pending = new WeakMap<GatewayReadPlan, Dispatch[]>();
  function remember<T extends GatewayReadReview["report"]>(report: T): T {
    if (report.complete) reviews.add(report);
    return report;
  }
  function reviewReadPlan(input: GatewayReadReview) {
    const request = fields(input, ["report", "reads", "limits", "priority", "requests", "untrustedInput", "requireAllTickets"]);
    if (!reviews.has(request.report)) throw invalid();
    const { preview, dispatch } = arrange(request);
    pending.set(preview, dispatch);
    return preview;
  }
  async function run(input: Omit<GatewayReadRun, "token">, send: (args: Dispatch, token: string) => Promise<McpReadGroup>,
    lifetime?: AbortSignal) {
    const { plan, signal, token } = fields(input as GatewayReadRun, lifetime ? ["plan", "signal"] : ["plan", "signal", "token"]);
    const dispatch = pending.get(plan);
    if (!dispatch || !(signal instanceof AbortSignal) || (!lifetime && (typeof token !== "string" || !token || /\s/.test(token)))) {
      throw new TypeError("Use a valid connection and its own unused read plan");
    }
    pending.delete(plan);
    return execute(plan, dispatch, lifetime ? AbortSignal.any([signal, lifetime]) : signal, args => send(args, token));
  }
  return { remember, reviewReadPlan, run };
}
