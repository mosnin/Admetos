import {
  MCP_READ_GROUP_ARGUMENT_BYTES, MCP_READ_LIST_LIMIT, planMcpReadGroups, scheduleMcpReadGroups,
  type McpReadGroup, type McpReadGroupCost, type McpReadGroupLimits, type McpReadGroupOutcome,
  type McpReadSchedule, type McpReadWaveLimits, type McpSearchDetails, type TaintLabel,
} from "@admetos/contracts";
import { snapshotReadGroup, type GatewayReadGroup } from "./mcp-read-group.js";
import { freezeReadResult, selectPreparedReads, type GatewayReadListReport } from "./mcp-read-list.js";
import type { GatewayRead } from "./mcp-reads.js";

export interface GatewayReadReview {
  /** Original, complete result of this connection's prepareReadList. */
  report: GatewayReadListReport;
  /** Independent, freely reorderable reads of one provenance and purpose. */
  reads: readonly GatewayRead[];
  /** Default no mixed groups and one group at a time. */
  limits?: McpReadGroupLimits & McpReadWaveLimits & { maxReads?: number };
  /** Choose a specific cost point. Default fewest requests. */
  requests?: number;
  untrustedInput?: TaintLabel;
}

/** Private local preview. References are zero-based. No grant or token. */
export interface GatewayReadPlan extends McpReadGroupCost, McpReadSchedule {
  version: 1;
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

function own(input: object, key: PropertyKey): unknown {
  const d = Object.getOwnPropertyDescriptor(input, key);
  if (!d?.enumerable || !("value" in d)) throw invalid();
  return d.value;
}

function fields<T extends object>(input: T, keys: (keyof T)[]): T {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) throw invalid();
  const copy = Object.create(null);
  for (const k of Reflect.ownKeys(input)) {
    if (!keys.includes(k as keyof T)) throw invalid();
    copy[k] = own(input, k);
  }
  return copy;
}

function dense(input: unknown[]): number {
  const n = Object.getOwnPropertyDescriptor(input, "length")?.value;
  if (Object.getPrototypeOf(input) !== Array.prototype || !Number.isSafeInteger(n) ||
      Reflect.ownKeys(input).length !== n + 1) throw invalid();
  return n;
}

// Snapshot data properties only. Charge a lower bound on JSON bytes
// before descending, including repeated subtrees. The shared wire schema
// applies the final encoded limit. No getters, toJSON, lossy numbers or holes.
function json<T>(value: T): T {
  let left = MCP_READ_GROUP_ARGUMENT_BYTES;
  function charge(cost: number) {
    if ((left -= cost) < 0) throw invalid();
  }
  function copy(v: unknown, depth: number): unknown {
    charge(1);
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0)) return v;
    if (typeof v === "string") { charge(v.length); return v; }
    if (typeof v !== "object" || depth >= 48) throw invalid();
    if (Array.isArray(v)) {
      const length = dense(v);
      if (length > left) throw invalid();
      return Array.from({ length }, (_, i) => copy(own(v, i), depth + 1));
    }
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw invalid();
    const out = Object.create(null);
    const keys = Reflect.ownKeys(v);
    if (keys.length > left) throw invalid();
    for (const key of keys) {
      if (typeof key !== "string") throw invalid();
      charge(key.length + 3);
      out[key] = copy(own(v, key), depth + 1);
    }
    return out;
  }
  return copy(value, 0) as T;
}

function arrange(input: GatewayReadReview) {
  const { report, reads, requests, limits = {}, untrustedInput } = input;
  if (!Array.isArray(reads) || reads.length < 2 || reads.length > MCP_READ_LIST_LIMIT) throw invalid();
  const { maxReads = MCP_READ_LIST_LIMIT, maxParallelGroups = 1, maxInFlightReads,
    maxMixedGroups = 0, ...costs } = fields(limits, [
    "maxReads", "maxParallelGroups", "maxInFlightReads", "maxMixedGroups", "maxRequests", "maxProductListings",
  ]);
  const count = dense(reads);
  if (!Number.isSafeInteger(maxReads) || maxReads < count) throw invalid();
  const items = Array.from({ length: count }, (_, i) => {
    const { name, arguments: args = {} } = fields(own(reads, i) as GatewayRead, ["name", "arguments"]);
    if (typeof name !== "string") throw invalid();
    return { name, arguments: json(args) };
  });
  const label = untrustedInput === undefined ? {} : { untrustedInput: json(untrustedInput) };
  const plans = planMcpReadGroups(items.map(r => r.name), { ...costs, maxMixedGroups });
  const choice = requests === undefined ? plans[0] : plans.find(p => p.requests === requests);
  if (!choice) throw invalid();
  const { groups, ...cost } = choice;
  const schedule = scheduleMcpReadGroups(groups.map(g => g.names.length),
    { maxParallelGroups, ...(maxInFlightReads === undefined ? {} : { maxInFlightReads }) });
  if (!schedule) throw invalid();
  const index = new Map(items.map((r, i) => [r.name, i]));
  const waves: number[] = [];
  schedule.waves.forEach((wave, i) => wave.groups.forEach(g => { waves[g] = i; }));
  const preview: GatewayReadPlan = { version: 1, ...cost, ...schedule, reads: [], groups: [] };
  const signal = new AbortController().signal;
  const dispatch = groups.map(({ names }, group) => {
    const positions = names.map(name => index.get(name)!);
    const prepared = selectPreparedReads(report, names);
    const snapshot = snapshotReadGroup({ signal, prepared, reads: positions.map(i => items[i]!), ...label });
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
  return { preview: freezeReadResult(preview), dispatch };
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
  return freezeReadResult<GatewayReadRunReport>({
    status: complete ? "complete" : signal.aborted ? "cancelled" : "stopped", complete,
    wavesStarted, requestsStarted, readsStarted, successes, groups, reads,
  });
}

/** Instance-local provenance and consumption. Neither map owns a strong
 * reference to a report or plan. No credentials enter either map. */
export function createReadPlanScope() {
  const reviews = new WeakSet<GatewayReadListReport>();
  const pending = new WeakMap<GatewayReadPlan, Dispatch[]>();
  function remember(report: GatewayReadListReport) {
    if (report.complete) reviews.add(report);
    return report;
  }
  function reviewReadPlan(input: GatewayReadReview) {
    const request = fields(input, ["report", "reads", "limits", "requests", "untrustedInput"]);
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
