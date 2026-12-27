import { checkWorkspace, type PlacementLayout } from "@admetos/contracts/placement";
import { geometry, type AdmissionLimits } from "./geometry.js";
import { distribute, type GateAssignment, type UnitRow } from "./gate-balance.js";
import type { GateDemandInput, GateDemandRow } from "./gate-demand.js";
import { circulation } from "./gate-flow.js";

type Side = "left" | "right";

/** A group of interchangeable gates, after any known losses. */
export interface GatePool {
  readonly layout: PlacementLayout;
  readonly limits: Readonly<AdmissionLimits>;
  /** Count before losses, from one to one million. */
  readonly copies: number;
  /** Remove these gates before assigning any new work. */
  readonly unavailable?: number;
}

export interface GatePairInput {
  readonly left: GatePool;
  readonly right: GatePool;
  /** Count units. leftOnly and rightOnly include any running work. */
  readonly expected: GateDemandInput["expected"] & {
    readonly leftOnly: number;
    readonly rightOnly: number;
    readonly running: number;
  };
}

/**
 * A closed observation at the current admission stage. Set `only` for a
 * known side restriction. A running unit must identify a single surviving gate.
 */
export type GatePairRow = GateDemandRow & (
  | { readonly only?: never; readonly running?: never }
  | { readonly only: Side; readonly running?: true }
);

/** The row number names either a row or the first row of a whole group. */
export type GateConstraint =
  | { readonly scope: "total" }
  | { readonly scope: "workspace" | "row"; readonly row: number }
  | { readonly scope: "cell"; readonly row: number; readonly side: Side };

/**
 * Both lists count exactly the same input units with multiplicity. Even
 * the lower bounds on their left assignments exceed the upper bounds.
 */
export interface GateConflict {
  readonly minimum: number;
  readonly maximum: number;
  readonly lower: readonly GateConstraint[];
  readonly upper: readonly GateConstraint[];
}

export interface GateShare {
  readonly available: number;
  readonly total: number;
  /** Includes running rows. Never dispatch an existing reservation a second time. */
  gate(index: number): GateAssignment;
  /** Only nonempty survivors in order. Include running rows in the counts. */
  assignments(): IterableIterator<GateAssignment>;
}

export type GatePairPlan =
  | { readonly kind: "shortfall"; readonly conflict: GateConflict }
  | {
    readonly kind: "fits";
    /** All integers in this inclusive interval and no others are attainable. */
    readonly minLeft: number;
    readonly maxLeft: number;
    /** Construct one assignment for this exact left total, counting running rows. */
    at(leftTotal: number): { readonly left: GateShare; readonly right: GateShare };
  };

const SOURCE = 0, SINK = 1;
const bounded = (n: number, low: number, high: number) => Number.isSafeInteger(n) && n >= low && n <= high;

function fields(value: unknown, required: readonly string[], optional: readonly string[] = []) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return required.every(k => keys.includes(k)) && keys.every(k => required.includes(k) || optional.includes(k)) &&
    optional.every(k => !(k in value) || keys.includes(k));
}

function pool(side: GatePool) {
  if (!fields(side, ["layout", "limits", "copies"], ["unavailable"]) || !side.layout ||
      !fields(side.limits, ["total", "perWorkspace", "perCell"])) throw new TypeError("Expected one gate pool");
  const { copies, unavailable = 0, limits: { total, perWorkspace, perCell } } = side;
  if (!bounded(copies, 1, 1_000_000) || !bounded(unavailable, 0, copies) ||
      ![total, perWorkspace, perCell].every(n => bounded(n, 1, 1_000_000_000))) {
    throw new RangeError("Expected bounded gate counts and limits");
  }
  const available = copies - unavailable;
  return {
    available, total: total * available, org: perWorkspace * available,
    cell: perCell * available, cut: geometry(side.layout),
  };
}

type Bound = { rule: GateConstraint; from: number; to: number; low: number; high: number };
type Item = { count: number; org: number; left: number; right: number };
type Group = { id: number; next: number; count: number; rule: GateConstraint; left: boolean; right: boolean };
type Network = { points: number; arcs: Bound[]; items: Item[]; left: number; right: number };

function build(input: GatePairInput, rows: readonly GatePairRow[]): Network {
  if (!fields(input, ["left", "right", "expected"]) ||
      !fields(input.expected, ["rows", "total", "identified", "placed", "leftOnly", "rightOnly", "running"]) ||
      !Array.isArray(rows) || !bounded(rows.length, 0, 65_536)) {
    throw new TypeError("Expected a pair of gate pools and at most 65536 rows");
  }
  const a = pool(input.left), b = pool(input.right);
  const expected = { ...input.expected };
  const length = rows.length;
  if (length !== expected.rows || !bounded(expected.total, 0, 1_000_000_000_000_000)) {
    throw new RangeError("Expected matching rows and a bounded unit count");
  }

  const orgs = new Map<string, Group>(), cells = new Map<string, Group>();
  const arcs: Bound[] = [], items: Item[] = [];
  let points = 2;
  function group(index: Map<string, Group>, label: string, rule: GateConstraint, count: number) {
    let g = index.get(label);
    if (!g) {
      g = { id: points++, next: SINK, count: 0, rule: Object.freeze(rule), left: false, right: false };
      index.set(label, g);
    }
    g.count += count;
    return g;
  }

  let total = 0, identified = 0, placed = 0, leftOnly = 0, rightOnly = 0, running = 0;
  for (let i = 0; i < length; i++) {
    const row = rows[i]!;
    if (!fields(row, ["count"], ["orgId", "home", "only", "running"])) throw new TypeError("Unexpected gate row");
    const { count, orgId, home, only, running: live } = row;
    if (!bounded(count, 1, expected.total - total)) throw new RangeError("Unexpected reservation count");
    if (only !== undefined && only !== "left" && only !== "right") throw new TypeError("Unknown gate side");
    if (live !== undefined && (live !== true || !only || (only === "left" ? a : b).available !== 1)) {
      throw new TypeError("Running work must name a single surviving gate");
    }
    total += count;
    if (only === "left") leftOnly += count;
    if (only === "right") rightOnly += count;
    if (live) running += count;

    // Each unit takes a path from source to sink. It crosses exactly one row
    // edge and at most one workspace edge. Skip the not-yet-bound dimensions.
    let from = SOURCE, to = SINK, left = 0, right = 0;
    if (orgId !== undefined) {
      checkWorkspace(orgId);
      identified += count;
      from = group(orgs, orgId, { scope: "workspace", row: i }, count).id;
    }
    if (home !== undefined) {
      if (orgId === undefined) throw new TypeError("A mapped row needs a workspace");
      placed += count;
      // Two prefixes of one home are nested. Along each path we need only
      // the two occupied leaves, once if they coincide, finer first.
      const x = a.cut.cell(home), y = b.cut.cell(home);
      const u = group(cells, x, { scope: "cell", side: "left", row: i }, count);
      const v = x === y ? u : group(cells, y, { scope: "cell", side: "right", row: i }, count);
      u.left = true;
      v.right = true;
      left = u.id;
      right = v.id;
      if (x.length > y.length) u.next = right;
      if (y.length > x.length) v.next = left;
      to = x.length >= y.length ? left : right;
    }
    items.push({ org: from, count, left, right });
    arcs.push({ rule: Object.freeze({ scope: "row", row: i }), from, to,
      low: only === "left" ? count : 0, high: only === "right" ? 0 : count });
  }
  if (total !== expected.total || identified !== expected.identified || placed !== expected.placed ||
      leftOnly !== expected.leftOnly || rightOnly !== expected.rightOnly || running !== expected.running) {
    throw new RangeError("Mismatched stage or side totals");
  }

  // An edge carries the left share. Its complement must fit the right pool.
  function limit(rule: GateConstraint, from: number, to: number, n: number, left: number, right: number) {
    arcs.push({ rule, from, to, low: Math.max(0, n - right), high: Math.min(n, left) });
  }
  for (const org of orgs.values()) limit(org.rule, SOURCE, org.id, org.count, a.org, b.org);
  for (const g of cells.values()) {
    limit(g.rule, g.id, g.next, g.count, g.left ? a.cell : g.count, g.right ? b.cell : g.count);
  }
  limit(Object.freeze({ scope: "total" }), SINK, SOURCE, total, a.total, b.total);
  return { points, arcs, items, left: a.available, right: b.available };
}

function conflict(lower: Bound[], upper: Bound[]) {
  const minimum = lower.reduce((n, x) => n + x.low, 0);
  const maximum = upper.reduce((n, x) => n + x.high, 0);
  if (minimum <= maximum) throw new Error("Missing gate conflict");
  const terms = (bounds: Bound[]) => Object.freeze(bounds.map(b => b.rule));
  return Object.freeze({ kind: "shortfall" as const, conflict: Object.freeze({
    minimum, maximum, lower: terms(lower), upper: terms(upper),
  }) });
}

function solve(network: Network, fixed?: number) {
  const flow = circulation();
  for (let i = 0; i < network.points; i++) flow.vertex();
  // An input unit appears in at most five bounds (row, workspace, two
  // prefixes, total). At 10^15 units all capacities and sums remain exact.
  const edges = network.arcs.map(({ rule, from, to, low, high }) =>
    rule.scope === "total" && fixed !== undefined
      ? flow.bound(from, to, fixed, fixed) : flow.bound(from, to, low, high));
  const cut = flow.solve();
  return { flow, edges, cut };
}

function placement(network: Network, leftTotal: number) {
  const { flow, edges, cut } = solve(network, leftTotal);
  if (cut) throw new Error("Expected an attainable gate assignment");
  const a: UnitRow[] = [], b: UnitRow[] = [];
  let leftCount = 0, rightCount = 0;
  for (let row = 0; row < network.items.length; row++) {
    const { org, count, left, right } = network.items[row]!;
    const n = network.arcs[row]!.low + flow.extra(edges[row]!);
    if (n) a.push({ row, org, cell: left, count: n });
    if (n < count) b.push({ row, org, cell: right, count: count - n });
    leftCount += n;
    rightCount += count - n;
  }
  function share(items: UnitRow[], total: number, available: number): GateShare {
    return Object.freeze({ available, total, ...distribute(items, available) });
  }
  return Object.freeze({ left: share(a, leftCount, network.left), right: share(b, rightCount, network.right) });
}

function feasible(network: Network, minLeft: number, maxLeft: number) {
  return Object.freeze({
    kind: "fits" as const, minLeft, maxLeft,
    at(leftTotal: number) {
      if (!bounded(leftTotal, minLeft, maxLeft)) throw new RangeError("Left total outside feasible interval");
      return placement(network, leftTotal);
    },
  });
}

/**
 * Review simultaneous demand across two groups of interchangeable gates.
 * Each group can use its own prefix layout, losses and limits. An individual
 * running request must already be pinned to a single surviving gate.
 * This is an offline plan. It cannot transfer work, grant access or authorize
 * a release. Row numbers refer to the supplied order. Keep the plan private.
 */
export function planGatePair(input: GatePairInput, rows: readonly GatePairRow[]): GatePairPlan {
  const network = build(input, rows);
  for (const arc of network.arcs) if (arc.low > arc.high) return conflict([arc], [arc]);
  const { flow, edges, cut } = solve(network);
  if (cut) {
    return conflict(
      network.arcs.filter(e => cut[e.from]! < 0 && cut[e.to]! >= 0),
      network.arcs.filter(e => cut[e.from]! >= 0 && cut[e.to]! < 0),
    );
  }
  const last = edges.length - 1;
  const { low, high } = network.arcs[last]!;
  return feasible(network, ...flow.interval(edges[last]!, low, high));
}

/**
 * Check a reported shortfall by summing its two lists of bounds. Linear in
 * the input. Does not rerun the solver. As in planGatePair, a malformed
 * observation throws. A malformed or unsubstantiated proof returns false.
 */
export function verifyGateConflict(input: GatePairInput, rows: readonly GatePairRow[], proof: unknown): boolean {
  const { arcs, items, points } = build(input, rows);
  if (!fields(proof, ["minimum", "maximum", "lower", "upper"])) return false;
  const { minimum, maximum, lower, upper } = proof as GateConflict;
  if (!bounded(minimum, 1, 5e15) || !bounded(maximum, 0, 5e15) || minimum <= maximum) return false;
  const groups = new Int32Array(points);
  for (let i = items.length; i < arcs.length - 1; i++) {
    const arc = arcs[i]!;
    groups[arc.rule.scope === "workspace" ? arc.to : arc.from] = i;
  }
  // Each bound occurs at most once on either list. The canonical row of
  // a group is part of its identity here, even when another row shares it.
  const signed = new Int8Array(arcs.length);
  function sum(terms: readonly GateConstraint[], sign: number): number | undefined {
    if (!Array.isArray(terms) || terms.length > arcs.length) return;
    const seen = new Set<number>();
    let total = 0;
    for (let i = 0; i < terms.length; i++) {
      const term: GateConstraint = terms[i]!;
      if (!term || typeof term !== "object") return;
      let id: number;
      if (term.scope === "total") {
        if (!fields(term, ["scope"])) return;
        id = arcs.length - 1;
      } else {
        if (!bounded(term.row, 0, items.length - 1)) return;
        const row = items[term.row]!;
        if (term.scope === "cell") {
          if (!fields(term, ["scope", "row", "side"]) || (term.side !== "left" && term.side !== "right")) return;
          id = groups[row[term.side]]!;
        } else {
          if ((term.scope !== "row" && term.scope !== "workspace") || !fields(term, ["scope", "row"])) return;
          id = term.scope === "row" ? term.row : groups[row.org]!;
        }
      }
      const arc = arcs[id]!;
      if (seen.has(id) || arc.rule.scope !== term.scope ||
          ("row" in arc.rule && (!("row" in term) || arc.rule.row !== term.row)) ||
          (arc.rule.scope === "cell" && (term.scope !== "cell" || arc.rule.side !== term.side))) return;
      seen.add(id);
      signed[id]! += sign;
      total += sign > 0 ? arc.low : arc.high;
    }
    return total;
  }
  if (sum(lower, 1) !== minimum || sum(upper, -1) !== maximum) return false;
  const group = (v: number) => v === SOURCE ? 0 : signed[groups[v]!]!;
  return items.every(({ org, left, right }, i) => signed[i]! + signed[arcs.length - 1]! +
    group(org) + group(left) + (left === right ? 0 : group(right)) === 0);
}
