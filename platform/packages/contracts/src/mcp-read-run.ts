import { planMcpReadGroups, type McpReadGroupCost, type McpReadGroupLimits, type McpReadGroupPlan } from "./mcp-read-group-plan.js";
import { assignPacking, readPackings, type Packing } from "./mcp-read-packing.js";
import { scheduleMcpReadGroups, type McpReadSchedule, type McpReadWaveLimits } from "./mcp-read-schedule.js";
import { canonicalReadSet } from "./mcp-read-set.js";

export interface McpReadRunLimits extends McpReadGroupLimits, McpReadWaveLimits {
  maxReads?: number;
  maxWaves?: number;
}

export interface McpReadRunCost extends McpReadGroupCost {
  waveCount: number;
  peakGroups: number;
  peakReads: number;
}

export interface McpReadRunPlan extends McpReadGroupPlan, McpReadSchedule {
  waveCount: number;
}

function constraints(input: McpReadRunLimits) {
  const invalid = () => new TypeError("Use nonnegative integer limits, 1–3 parallel groups and 2–9 simultaneous reads");
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) throw invalid();
  const caps = {
    maxReads: 64, maxRequests: 32, maxProductListings: 64, maxMixedGroups: 0, maxWaves: 32,
    maxParallelGroups: 1, maxInFlightReads: 9,
  };
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !Object.hasOwn(caps, key)) throw invalid();
    const d = Object.getOwnPropertyDescriptor(input, key);
    if (!d?.enumerable || !("value" in d) || !Number.isSafeInteger(d.value) || d.value < 0) throw invalid();
    caps[key as keyof McpReadRunLimits] = d.value;
  }
  if (caps.maxParallelGroups < 1 || caps.maxParallelGroups > 3 || caps.maxInFlightReads < 2 || caps.maxInFlightReads > 9) {
    throw invalid();
  }
  return caps;
}

function choices(sizes: readonly number[], caps: Required<McpReadRunLimits>) {
  const { total, options } = readPackings(sizes);
  const { maxParallelGroups, maxInFlightReads } = caps;
  const limits = { maxParallelGroups, maxInFlightReads };
  const accepted: { cost: McpReadRunCost; witness: Packing }[] = [];
  if (total <= caps.maxReads) {
    let previous = 0, schedule: McpReadSchedule | undefined;
    for (const witness of options) {
      const { requests, productListings, mixedGroups } = witness;
      if (requests > caps.maxRequests || productListings > caps.maxProductListings || mixedGroups > caps.maxMixedGroups) continue;
      if (requests !== previous) {
        const triples = total - 2 * requests;
        schedule = scheduleMcpReadGroups(Array.from({ length: requests }, (_, i) => i < triples ? 3 : 2), limits);
        previous = requests;
      }
      if (!schedule || schedule.waves.length > caps.maxWaves) continue;
      const { peakGroups, peakReads } = schedule;
      const waveCount = schedule.waves.length;
      // At a fixed request count all choices have identical wave costs.
      // In increasing order of requests a later choice can never remove
      // an earlier one, so only earlier choices need to be consulted.
      if (accepted.some(({ cost }) => cost.productListings <= productListings && cost.mixedGroups <= mixedGroups &&
          cost.waveCount <= waveCount)) continue;
      accepted.push({ cost: { requests, productListings, mixedGroups, waveCount, peakGroups, peakReads }, witness });
    }
  }
  return { total, limits, accepted };
}

/** Nondominated requests, listings, mixed groups and waves. The two
 * peak counts break schedule ties for each choice. Defaults prohibit
 * mixing and start one group at a time. No names or credentials needed. */
export function mcpReadRunCosts(sizes: readonly number[], limits: McpReadRunLimits = {}): McpReadRunCost[] {
  return choices(sizes, constraints(limits)).accepted.map(p => p.cost);
}

/** Local plans only for approved, freely reorderable reads of a single
 * provenance. Never execute alternatives. See ADR 0178 for scope. */
export function planMcpReadRuns(names: readonly string[], limits: McpReadRunLimits = {}): McpReadRunPlan[] {
  const caps = constraints(limits);
  const byApp = canonicalReadSet(names, 2);
  const result = choices(byApp.map(app => app.length), caps);
  if (!result.accepted.length) return [];
  // Retain the published partition whenever it also appears here.
  const standard = planMcpReadGroups(byApp.flat());
  return result.accepted.map(({ cost, witness }) => {
    const old = standard.find(p => p.requests === cost.requests && p.productListings === cost.productListings &&
      p.mixedGroups === cost.mixedGroups);
    const groups = old?.groups ?? assignPacking(byApp, result.total, witness);
    const { waves } = scheduleMcpReadGroups(groups.map(g => g.names.length), result.limits)!;
    return { ...cost, groups, waves };
  });
}
