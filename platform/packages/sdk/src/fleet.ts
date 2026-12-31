import { FleetWindow, MAX_FLEET_SPLITS, OperationKey, argumentsHash } from "@admetos/contracts";
import { bridgeProfile } from "./fleet-bridge.js";
import { freezeJson } from "./definition.js";
import { HOME_BITS, admission, geometry, type AdmissionController, type AdmissionLimits, type Geometry } from "./geometry.js";

export { FleetWindow };
export {
  reviewGateDemand, planGateBatch,
  type GateDemandRow, type GateDemandInput, type GateDemandReview, type GateBatch, type GateAssignment,
} from "./gate-demand.js";
export {
  planGatePair, verifyGateConflict, type GatePool, type GatePairInput, type GatePairRow,
  type GateConstraint, type GateConflict, type GateShare, type GatePairPlan,
} from "./gate-pair.js";

type Immutable<T> = { readonly [K in keyof T]: Immutable<T[K]> };
/** Accept snapshots from geometry() without requiring mutable layout arrays. */
export type FleetInput = Immutable<FleetWindow>;

type Group = FleetWindow["groups"][number];
type Profile = Group["before"];
type Side = "before" | "after";
type Phase = Side | "rolling";
type Readings = Record<Phase, number>;
const phases = ["before", "rolling", "after"] as const;
const zero = (): Readings => ({ before: 0, rolling: 0, after: 0 });

export interface FleetPeak extends Readonly<AdmissionLimits> {
  /** First budget leaf with the maximum perCell bound. The root is the empty string. */
  readonly prefix: string;
  readonly excessCells: number;
  readonly exceeded: readonly (keyof AdmissionLimits)[];
}

export interface FleetReview {
  readonly kind: "fits" | "hold";
  readonly windowHash: string;
  readonly cells: number;
  readonly before: FleetPeak;
  readonly rolling: FleetPeak;
  readonly after: FleetPeak;
}

export interface FleetBinding {
  readonly appId: string;
  readonly domain: string;
  /** From the approved review, delivered independently of the untrusted candidate. */
  readonly windowHash: string;
  readonly group: string;
  readonly index: number;
  readonly side: Side;
}

export interface FleetGate extends Pick<AdmissionController, "prepare"> {
  readonly appId: string;
  readonly binding: FleetBinding;
  /** Irreversible for this instance. Existing reservations can still identify, enter and release. */
  retire(): void;
  stats(): ReturnType<AdmissionController["stats"]> & { phase: "live" | "draining" | "retired" };
}

/** Count leaves and find the first prefix of each occupied depth without visiting the uniform grid. */
function leaves(layout: Geometry["layout"]) {
  const { depth, splits } = layout;
  const count = new Array<number>(HOME_BITS + 1).fill(0);
  count[depth] = 2 ** depth;
  const first = new Map<number, string>();
  const internal = new Set(splits);
  function consider(prefix: string) {
    if (internal.has(prefix)) return;
    const current = first.get(prefix.length);
    if (current === undefined || prefix < current) first.set(prefix.length, prefix);
  }
  for (const p of splits) {
    count[p.length]! -= 1;
    count[p.length + 1]! += 2;
    consider(p + "0");
    consider(p + "1");
  }
  if (count[depth]) {
    // At most one more candidate than the number of exceptions.
    for (let i = 0; !first.has(depth); i++) consider(depth ? i.toString(2).padStart(depth, "0") : "");
  }
  return { first, count };
}

/**
 * A split adds one local leaf to exactly one budget leaf if wholly inside
 * that leaf. Splitting a strict ancestor never increases its contribution.
 */
function extras(profile: Profile, budget: Geometry) {
  const result = new Map<string, number>();
  for (const p of profile?.layout.splits ?? []) {
    const cell = budget.cell(parseInt(p.padEnd(HOME_BITS, "0"), 2));
    if (cell.length <= p.length) result.set(cell, (result.get(cell) ?? 0) + 1);
  }
  return result;
}

function cellBound(profile: Profile, length: number, extra = 0) {
  if (!profile) return 0;
  const intersections = 2 ** Math.max(0, profile.layout.depth - length) + extra;
  const { total, perCell } = profile.limits;
  // Avoid a potentially inexact product even when the total already binds.
  return intersections >= Math.ceil(total / perCell) ? total : intersections * perCell;
}

function workspace(profile: Profile) {
  return profile ? Math.min(profile.limits.total, profile.limits.perWorkspace) : 0;
}

function accumulate(target: Readings, group: Group, a: number, b: number, sign = 1) {
  const n = group.copies * sign;
  target.before += n * a;
  target.after += n * b;
  target.rolling += n * (group.handoff === "exclusive" ? Math.max(a, b) : a + b);
}

function measure(window: FleetWindow, windowHash: string): FleetReview {
  const budget = geometry(window.budget.layout);
  const limits = window.budget.limits;
  const { first, count } = leaves(budget.layout);
  const base = Array.from({ length: HOME_BITS + 1 }, zero);
  const delta = new Map<string, Readings>();
  const total = zero(), perWorkspace = zero();
  for (const group of window.groups) {
    const { before: a, after: b } = group;
    // A reservation can be waiting for identity or the request body. No
    // cell limit can be relied upon to reduce either of these first bounds.
    accumulate(total, group, a?.limits.total ?? 0, b?.limits.total ?? 0);
    accumulate(perWorkspace, group, workspace(a), workspace(b));
    for (const length of first.keys()) {
      accumulate(base[length]!, group, cellBound(a, length), cellBound(b, length));
    }
    const left = extras(a, budget), right = extras(b, budget);
    for (const cell of new Set([...left.keys(), ...right.keys()])) {
      const n = cell.length;
      const adjustment = delta.get(cell) ?? zero();
      // Subtract the original group contribution, including its original
      // choice of side. A local exception can change which side is worse.
      accumulate(adjustment, group, cellBound(a, n), cellBound(b, n), -1);
      accumulate(adjustment, group, cellBound(a, n, left.get(cell)), cellBound(b, n, right.get(cell)));
      delta.set(cell, adjustment);
    }
  }
  function peak(phase: Phase): FleetPeak {
    let prefix = "", perCell = -1, excessCells = 0;
    function consider(p: string, n: number) {
      if (n > perCell || (n === perCell && p < prefix)) { perCell = n; prefix = p; }
    }
    for (const [n, p] of first) {
      const ordinary = base[n]![phase];
      if (ordinary > limits.perCell) excessCells += count[n]!;
      consider(p, ordinary);
    }
    for (const [p, adjustment] of delta) {
      const ordinary = base[p.length]![phase];
      const bound = ordinary + adjustment[phase];
      if (ordinary <= limits.perCell && bound > limits.perCell) excessCells++;
      consider(p, bound);
    }
    const values = { total: total[phase], perWorkspace: perWorkspace[phase], perCell };
    const exceeded = (["total", "perWorkspace", "perCell"] as const).filter((key) => values[key] > limits[key]);
    return { ...values, prefix, excessCells, exceeded };
  }
  const rolling = peak("rolling");
  return freezeJson({
    kind: rolling.exceeded.length ? "hold" : "fits",
    windowHash, cells: budget.cellCount, before: peak("before"), rolling, after: peak("after"),
  });
}

async function evaluate(input: FleetInput) {
  // Zod copies all nested input before the first suspension.
  const window = FleetWindow.parse(input);
  window.groups.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  window.budget.layout.splits.sort();
  for (const group of window.groups) {
    group.before?.layout.splits.sort();
    group.after?.layout.splits.sort();
  }
  const hash = await argumentsHash({ protocol: "admetos.fleet.window.v1", window });
  return { window, review: measure(window, hash) };
}

/**
 * Worst simultaneous local reservations under one trusted inventory.
 * The three dimensions are separate maxima. No request or process
 * coordination takes place. A fit neither grants access nor starts gates.
 */
export async function reviewFleet(input: FleetInput): Promise<FleetReview> {
  return (await evaluate(input)).review;
}

/**
 * Bind a fixed local controller to one reviewed position. The supervisor
 * must enforce uniqueness and the declared overlap across processes. A
 * digest binds exact inputs but cannot authenticate or fence an instance.
 */
export async function openFleetGate(input: FleetInput, expected: FleetBinding): Promise<FleetGate> {
  const { appId, domain, windowHash, group, index, side } = expected;
  const { window, review } = await evaluate(input);
  const role = window.groups.find((g) => g.name === group);
  if (review.kind !== "fits" || windowHash !== review.windowHash || appId !== window.appId || domain !== window.domain ||
      !role || !Number.isSafeInteger(index) || index < 0 || index >= role.copies || (side !== "before" && side !== "after")) {
    throw new TypeError("Expected a matching fleet budget, review and position");
  }
  const member = role[side];
  if (!member) throw new TypeError("No gate at this position");
  const gate = admission(member.limits, geometry(member.layout));
  let closing = false;
  return Object.freeze<FleetGate>({
    appId, binding: Object.freeze({ appId, domain, windowHash, group, index, side }),
    prepare: () => closing ? undefined : gate.prepare(),
    retire() { closing = true; },
    stats() {
      const state = gate.stats();
      return { ...state, phase: !closing ? "live" : state.active ? "draining" : "retired" };
    },
  });
}

export interface FleetStage {
  readonly window: FleetInput;
  readonly review: FleetReview;
}

export type FleetPlan =
  | { readonly kind: "direct"; readonly direct: FleetReview }
  | { readonly kind: "hold"; readonly direct: FleetReview; readonly reason:
      "endpoint" | "overlap" | "no_retained_group" | "revision_gap" | "description_limit" }
  | { readonly kind: "staged"; readonly direct: FleetReview; readonly first: FleetStage; readonly second: FleetStage };

/**
 * Propose an intermediate grouping for an exclusive, over-budget handoff.
 * Both reviews assume a strict barrier. Finish the first and verify its
 * entire inventory before starting the second. No operator action is taken.
 */
export async function planFleetTransition(input: FleetInput, proposal: {
  first: string; second: string; intermediateRevision?: number;
}): Promise<FleetPlan> {
  const { first, second, intermediateRevision } = proposal;
  if (!OperationKey.safeParse(first).success || !OperationKey.safeParse(second).success ||
      new Set([first, second, input.reference]).size !== 3 ||
      (intermediateRevision !== undefined && (!Number.isSafeInteger(intermediateRevision) || intermediateRevision < 1))) {
    throw new TypeError("Expected two fresh review references and a valid optional intermediate revision");
  }
  const { window, review: direct } = await evaluate(input);
  if (direct.kind === "fits") return Object.freeze({ kind: "direct", direct });
  const hold = (reason: Extract<FleetPlan, { kind: "hold" }>["reason"]): FleetPlan =>
    Object.freeze({ kind: "hold", direct, reason });
  if (direct.before.exceeded.length || direct.after.exceeded.length) return hold("endpoint");
  if (window.groups.some(g => g.before && g.after && g.handoff === "overlap")) return hold("overlap");
  const start: Group[] = [], end: Group[] = [];
  let retained = 0;
  for (const group of window.groups) {
    if (!group.after) { start.push(group); continue; }
    if (!group.before) { end.push(group); continue; }
    const bridge = bridgeProfile(group.before, group.after, intermediateRevision);
    if (!bridge) return hold("revision_gap");
    start.push({ ...group, after: bridge });
    end.push({ ...group, before: bridge });
    retained += group.copies;
  }
  if (!retained) return hold("no_retained_group");
  const tooLarge = (groups: readonly Group[]) => groups.reduce((n, g) =>
    n + (g.before?.layout.splits.length ?? 0) + (g.after?.layout.splits.length ?? 0), 0) > MAX_FLEET_SPLITS;
  if (tooLarge(start) || tooLarge(end)) return hold("description_limit");
  const a = await evaluate({
    ...window, reference: first, expected: { before: window.expected.before, after: retained }, groups: start,
  });
  const b = await evaluate({
    ...window, reference: second, expected: { before: retained, after: window.expected.after }, groups: end,
  });
  if (a.review.kind !== "fits" || b.review.kind !== "fits") {
    throw new Error("Common coarsening exceeded a verified endpoint");
  }
  return freezeJson({ kind: "staged", direct, first: a, second: b });
}
