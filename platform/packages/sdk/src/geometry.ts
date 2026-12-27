import { HOME_BITS, cellPrefix, layoutIssue, parseUrn, stableHashLanes, type PlacementLayout } from "@admetos/contracts/placement";
import type { CellLayout } from "@admetos/contracts";

export { HOME_BITS };
export type { CellLayout };
export interface RecordAddress {
  readonly orgId: string;
  readonly subject: string;
  /** Placement hint. Always store, compare and authorize the full (orgId, subject). */
  readonly home: number;
}

export interface Route extends RecordAddress {
  /** Binary prefix of the home. The root is "". */
  readonly cell: string;
  readonly revision: number;
}

/**
 * Coordinate v1. JSON's two-element array preserves the boundary, including
 * quotes and controls. Mix both lanes of the platform's stableHash, then apply
 * MurmurHash3's public-domain fmix32 to spread nearby IDs across high bits.
 * This is a load distribution function. Collisions are normal.
 */
export function homeOf(orgId: string, subject: string): number {
  checkWorkspace(orgId);
  if (typeof subject !== "string" || subject.length > 256 || !parseUrn(subject)) throw new TypeError("Expected a record URN");
  const [a, b] = stableHashLanes(JSON.stringify([orgId, subject]));
  let x = a ^ ((b << 13) | (b >>> 19));
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (x ^ (x >>> 16)) >>> (32 - HOME_BITS);
}

/** The complete logical key, independent of caller, token, operation and revision. */
export function address(orgId: string, subject: string): RecordAddress {
  return Object.freeze({ orgId, subject, home: homeOf(orgId, subject) });
}

/** A stable, versioned name for a host's private shard binding, for example a Durable Object. */
export function homeName(home: number): string {
  checkHome(home);
  return "v1/" + home.toString(16).padStart(HOME_BITS / 4, "0");
}

function checkWorkspace(orgId: string) {
  if (typeof orgId !== "string" || !orgId || orgId.length > 128 || /[\x00-\x1f\x7f]/u.test(orgId)) throw new TypeError("Invalid workspace id");
}

function checkHome(home: number) {
  if (!Number.isInteger(home) || home < 0 || home >= 2 ** HOME_BITS) throw new RangeError("Invalid home");
}

type Layout = PlacementLayout;
export interface Geometry {
  readonly layout: Layout;
  readonly cellCount: number;
  cell(home: number): string;
  route(orgId: string, subject: string): Route;
  /** Plan a change. Persist with compare-and-set on the previous revision. */
  split(leaf: string): Geometry;
  /** Merge two sibling leaves. Even a reversal advances the revision. */
  merge(parent: string): Geometry;
}

const SINGLE: Layout = { geometryVersion: 1, revision: 1, depth: 0, splits: [] };

// V1 has two 12-bit halves. Share only the spelling of numbers, never
// workspace data or routing decisions. A one-cell deployment never fills it.
const HALF = 12;
const MASK = 0xfff;
let labels: string[] | undefined;
function halfLabel(value: number) {
  labels ??= new Array<string>(1 << HALF);
  return labels[value] ??= value.toString(2).padStart(HALF, "0");
}

/** O(exceptions) plus at most 4 KiB of prefix lengths. No table of record owners. */
export function geometry(input: Layout = SINGLE): Geometry {
  const issue = layoutIssue(input);
  if (issue) throw new TypeError(issue.message);
  const layout = Object.freeze({
    geometryVersion: input.geometryVersion, revision: input.revision, depth: input.depth,
    splits: Object.freeze([...input.splits].sort()),
  });
  const { revision, depth, splits } = layout;
  // Lexical order puts each parent before its descendants. Fill its interval
  // with the next depth, then let children refine their subintervals. Uniform
  // cuts need no table. Beyond twelve bits, store only explicit exceptions.
  const width = Math.min(HALF, splits.reduce((n, p) => Math.max(n, p.length), 0));
  const heads = splits.length && depth <= width ? new Uint8Array(1 << width).fill(depth) : undefined;
  let tail: Set<number> | undefined;
  for (const p of splits) {
    if (heads && p.length <= width) {
      const count = 1 << (width - p.length);
      const first = (p ? parseInt(p, 2) : 0) * count;
      heads.fill(p.length + 1, first, first + count);
    } else {
      // A leading one encodes length, preserving all leading zeroes of p.
      (tail ??= new Set()).add(parseInt("1" + p, 2));
    }
  }
  function cell(home: number): string {
    checkHome(home);
    if (!depth && !heads) return "";
    let n = heads ? heads[home >>> (HOME_BITS - width)]! : depth;
    while (tail?.has((1 << n) + (home >>> (HOME_BITS - n)))) n++;
    if (n <= HALF) return halfLabel(home >>> (HOME_BITS - n)).slice(HALF - n);
    return halfLabel(home >>> HALF) + halfLabel(home & MASK).slice(0, n - HALF);
  }
  const change = (splits: string[]) => geometry({ ...layout, revision: revision + 1, splits });
  return Object.freeze({
    layout,
    cellCount: 2 ** depth + splits.length,
    cell,
    route(orgId: string, subject: string): Route {
      const key = address(orgId, subject);
      return Object.freeze({ ...key, cell: cell(key.home), revision });
    },
    split(leaf: string) {
      if (!cellPrefix(leaf)) throw new TypeError("Expected a cell prefix");
      if (leaf.length === HOME_BITS || cell(parseInt(leaf.padEnd(HOME_BITS, "0"), 2)) !== leaf) {
        throw new RangeError("Expected a splittable leaf");
      }
      return change([...splits, leaf]);
    },
    merge(parent: string) {
      if (!cellPrefix(parent)) throw new TypeError("Expected a cell prefix");
      if (!splits.includes(parent) || splits.includes(parent + "0") || splits.includes(parent + "1")) {
        throw new RangeError("Expected two sibling leaves");
      }
      return change(splits.filter((prefix) => prefix !== parent));
    },
  });
}

export interface AdmissionLimits {
  total: number;
  perWorkspace: number;
  perCell: number;
}

export type Admission =
  | { readonly ok: false; readonly reason: "total" | "workspace" | "cell" }
  | { readonly ok: true; readonly route: Route; release(): void };

/** One total slot during authentication. Bind a verified workspace before reading the body. */
export interface AdmissionReservation {
  /** Once only. False releases the entire reservation when the tenant is at its limit. */
  identify(orgId: string): boolean;
  /** Attach the exact record once known, using the current cut. A cell refusal releases the reservation. */
  enter(subject: string): Admission;
  /** Safe in finally at every stage. Both handles release the same slot. */
  release(): void;
}

export type RegroupResult =
  | { kind: "applied"; revision: number; active: number; regrouped: number }
  | { kind: "hold"; revision: number; reason: "revision" | "cell_capacity" };

/**
 * Local concurrency, separate from platform rate limits. No waiting queue or
 * per-user history. Acquire synchronously, release in finally even on abort.
 * reconfigure() switches a drained gate. regroup() projects every active
 * home onto a proposed cut and swaps only if the whole projection fits.
 */
export function admission(limits: AdmissionLimits, initial: Geometry = geometry()) {
  const { total, perWorkspace, perCell } = limits;
  if (![total, perWorkspace, perCell].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError("Concurrency limits must be positive integers");
  }
  let current = geometry(initial.layout);
  let active = 0;
  const workspaces = new Map<string, number>();
  const homes = new Map<number, number>();
  let cells = new Map<string, number>();
  function decrement<Key>(counts: Map<Key, number>, key: Key) {
    const left = counts.get(key)! - 1;
    if (left) counts.set(key, left);
    else counts.delete(key);
  }
  function prepare(): AdmissionReservation | undefined {
    if (active >= total) return;
    active++;
    let held = true, org: string | undefined, route: Route | undefined;
    function release() {
      if (!held) return;
      held = false;
      active--;
      if (org !== undefined) decrement(workspaces, org);
      if (!route) return;
      decrement(homes, route.home);
      // The published ticket remembers its original route for tracing.
      // The charge follows its home through every successful regroup.
      decrement(cells, current.layout.revision === route.revision ? route.cell : current.cell(route.home));
    }
    return Object.freeze<AdmissionReservation>({
      identify(orgId) {
        if (!held || org !== undefined) throw new Error("Reservation cannot change workspace");
        try { checkWorkspace(orgId); } catch (error) { release(); throw error; }
        const count = workspaces.get(orgId) ?? 0;
        if (count >= perWorkspace) { release(); return false; }
        org = orgId;
        workspaces.set(orgId, count + 1);
        return true;
      },
      enter(subject) {
        if (!held || org === undefined || route) throw new Error("Expected an identified, unrouted reservation");
        let next: Route;
        try { next = current.route(org, subject); } catch (error) { release(); throw error; }
        const count = cells.get(next.cell) ?? 0;
        if (count >= perCell) { release(); return { ok: false, reason: "cell" }; }
        route = next;
        cells.set(route.cell, count + 1);
        homes.set(route.home, (homes.get(route.home) ?? 0) + 1);
        return { ok: true, route, release };
      },
      release,
    });
  }
  return {
    /** Returns undefined at the total limit. Charge pending checks until the underlying work settles. */
    prepare,
    enter(orgId: string, subject: string): Admission {
      const slot = prepare();
      if (!slot) return { ok: false, reason: "total" };
      if (!slot.identify(orgId)) return { ok: false, reason: "workspace" };
      return slot.enter(subject);
    },
    /** False leaves the old cut and every counter intact. */
    reconfigure(expectedRevision: number, next: Geometry): boolean {
      if (active || current.layout.revision !== expectedRevision || next.layout.revision <= expectedRevision) return false;
      current = geometry(next.layout);
      return true;
    },
    /** Synchronous, explicit adoption. Retain the old cut and every charge on a capacity or revision hold. */
    regroup(expectedRevision: number, next: Geometry): RegroupResult {
      const { revision } = current.layout;
      if (revision !== expectedRevision || next.layout.revision <= revision) return { kind: "hold", reason: "revision", revision };
      const candidate = geometry(next.layout);
      const proposed = new Map<string, number>();
      let regrouped = 0;
      for (const [home, held] of homes) {
        const cell = candidate.cell(home);
        const count = (proposed.get(cell) ?? 0) + held;
        if (count > perCell) return { kind: "hold", reason: "cell_capacity", revision };
        proposed.set(cell, count);
        if (current.cell(home) !== cell) regrouped += held;
      }
      current = candidate;
      cells = proposed;
      return { kind: "applied", revision: current.layout.revision, active, regrouped };
    },
    stats: () => ({ active, workspaces: workspaces.size, cells: cells.size, revision: current.layout.revision }),
  };
}
export type AdmissionController = ReturnType<typeof admission>;
