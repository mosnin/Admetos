import { HOME_BITS, checkWorkspace, type PlacementLayout } from "@admetos/contracts/placement";
import { distribute, type GateAssignment, type UnitRow } from "./gate-balance.js";
import { geometry, type AdmissionLimits } from "./geometry.js";

export type { GateAssignment };

/** A simultaneous count at one admission stage. Only mapped requests have a home. */
export type GateDemandRow =
  | { readonly count: number; readonly orgId?: never; readonly home?: never }
  | { readonly count: number; readonly orgId: string; readonly home?: number };

/** One service and one cut. The host supplies a complete private observation and independent controls. */
export interface GateDemandInput {
  readonly layout: PlacementLayout;
  readonly limits: Readonly<AdmissionLimits>;
  /** Identical gates before loss, up to one million. */
  readonly copies: number;
  /** Remove these copies before attempting a fresh assignment. */
  readonly unavailable?: number;
  /** Each total contains the next. Count a reservation once at its current stage. */
  readonly expected: {
    readonly rows: number;
    readonly total: number;
    readonly identified: number;
    readonly placed: number;
  };
}

export interface GateDemandReview {
  readonly kind: "fits" | "shortfall";
  readonly available: number;
  /** Total slots and maxima at any one known workspace and any one mapped cell. */
  readonly peak: Readonly<AdmissionLimits>;
  /** Copies required by each dimension in isolation. */
  readonly required: Readonly<AdmissionLimits>;
  /** Exact minimum for a fresh batch only. No commitment, admission or online scheduling. */
  readonly minimum: number;
}

export type GateBatch =
  | (GateDemandReview & { readonly kind: "shortfall" })
  | (GateDemandReview & {
    readonly kind: "fits";
    /** Inspect a surviving position without expanding every other assignment. */
    gate(index: number): GateAssignment;
    /** Iterate nonempty positions in order. Output can be large. */
    assignments(): IterableIterator<GateAssignment>;
  });

const MAX_UNITS = 1_000_000_000_000_000;
const integer = (n: number, low: number, high: number) => Number.isSafeInteger(n) && n >= low && n <= high;

function countFor(n: number, limit: number) {
  const r = n % limit;
  return (n - r) / limit + Number(r !== 0);
}

function scan(input: GateDemandInput, rows: Iterable<GateDemandRow>, retain?: UnitRow[]): GateDemandReview {
  const { layout, copies, unavailable = 0, limits, expected } = input;
  const { total, perWorkspace, perCell } = limits;
  const { rows: expectedRows, total: units, identified, placed } = expected;
  if (!integer(copies, 1, 1_000_000) || !integer(unavailable, 0, copies) ||
      ![total, perWorkspace, perCell].every(n => integer(n, 1, 1_000_000_000)) ||
      !integer(units, 0, MAX_UNITS) || !integer(expectedRows, 0, units) ||
      !integer(identified, 0, units) || !integer(placed, 0, identified)) {
    throw new RangeError("Expected bounded gate counts, limits and nested control totals");
  }
  const cut = geometry(layout);
  // A set leading bit keeps the root distinct from every deeper prefix.
  // Allocate pages lazily, including on a 24-bit uniform cut.
  const cells = new Map<number, Float64Array>();
  // The ordered path releases each workspace before counting the next. Only
  // the smaller unordered batch construction retains labels during the scan.
  const orgs = retain ? new Map<string, { id: number; n: number }>() : undefined;
  let previous = "", current = 0, seen = 0, all = 0, known = 0, mapped = 0, workspace = 0, cell = 0;
  for (const row of rows) {
    if (++seen > expectedRows || !row || typeof row !== "object" || Array.isArray(row) ||
        Object.keys(row).some(k => k !== "orgId" && k !== "home" && k !== "count")) {
      throw new TypeError("Expected one private reservation count per input row");
    }
    const { count, orgId, home } = row;
    if (!integer(count, 1, units - all)) throw new RangeError("Unexpected reservation count");
    all += count;
    let org = 0, label = 0;
    if (orgId !== undefined) {
      checkWorkspace(orgId);
      known += count;
      if (orgs) {
        let record = orgs.get(orgId);
        if (!record) { record = { id: orgs.size + 1, n: 0 }; orgs.set(orgId, record); }
        record.n += count;
        org = record.id;
        workspace = Math.max(workspace, record.n);
      } else {
        if (orgId < previous) throw new RangeError("Order the rows by workspace id");
        if (orgId !== previous) { current = 0; previous = orgId; }
        current += count;
        workspace = Math.max(workspace, current);
      }
      if (home !== undefined) {
        const depth = cut.cell(home).length;
        label = (1 << depth) + (home >>> (HOME_BITS - depth));
        const page = label >>> 8, pos = label & 255;
        let counts = cells.get(page);
        if (!counts) { counts = new Float64Array(256); cells.set(page, counts); }
        counts[pos]! += count;
        cell = Math.max(cell, counts[pos]!);
        mapped += count;
      }
    } else if (home !== undefined || (!orgs && previous)) {
      throw new RangeError("Unidentified rows must precede known workspaces and omit the home");
    }
    retain?.push({ row: seen - 1, org, cell: label, count });
  }
  if (seen !== expectedRows || all !== units || known !== identified || mapped !== placed) {
    throw new RangeError("The batch differs from the expected row and stage totals");
  }
  const peak = Object.freeze({ total: all, perWorkspace: workspace, perCell: cell });
  const required = Object.freeze({
    total: countFor(all, total), perWorkspace: countFor(workspace, perWorkspace), perCell: countFor(cell, perCell),
  });
  const minimum = Math.max(required.total, required.perWorkspace, required.perCell);
  const available = copies - unavailable;
  return Object.freeze({ kind: minimum <= available ? "fits" : "shortfall", available, peak, required, minimum });
}

/**
 * Exact minimum for an unassigned snapshot on identical local admission gates.
 * Put unidentified rows first, then use ascending workspace id (JS string order).
 * Stages must be simultaneous. Previous assignments and future bindings are outside this calculation.
 */
export function reviewGateDemand(input: GateDemandInput, ordered: Iterable<GateDemandRow>): GateDemandReview {
  return scan(input, ordered);
}

/**
 * Construct an integer distribution across all surviving gates. Input order is
 * arbitrary. A row may have many simultaneous units. They need not stay together.
 * Use offline only, for at most 65,536 input rows. The result carries no authority.
 */
export function planGateBatch(input: GateDemandInput, rows: readonly GateDemandRow[]): GateBatch {
  if (!Array.isArray(rows) || rows.length > 65_536) throw new RangeError("Expected at most 65536 rows");
  const counts: UnitRow[] = [];
  const n = rows.length;
  function* indexed() {
    for (let i = 0; i < n; i++) yield rows[i]!;
  }
  const review = scan(input, indexed(), counts);
  if (review.kind === "shortfall") return Object.freeze({ ...review, kind: "shortfall" as const });
  return Object.freeze({ ...review, kind: "fits" as const, ...distribute(counts, review.available) });
}
