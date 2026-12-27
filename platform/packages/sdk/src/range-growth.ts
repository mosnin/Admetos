import { copyOrder } from "./range-copy.js";
import { freezeJson } from "./json.js";
import { accepted, ceiling, checkCount, rangeDirectory, sampleCopy,
  type RangeDirectory, type RangePartition, type RangeSample } from "./range-map.js";
import { bindRanks, loadIndex, type RangeEvidence, type RangeRank, type WeightIndex, type WeightRun } from "./range-peak.js";
import type { RangeBoundary } from "./range-order.js";

/** Closed observation at an existing position. An empty position is retained as zero, zero. */
export interface RangeOccupancy {
  readonly records: number;
  readonly units: number;
}

export interface GrowthWindow {
  readonly current: RangePartition;
  /** Counts for each existing position in the same address order and snapshot as the weight runs. */
  readonly occupancy: readonly RangeOccupancy[];
  /** Total final positions, including every old position that remains empty. */
  readonly maxPositions: number;
  /** Count a key once if its existing writer would be subdivided, regardless of later copies. */
  readonly maxAffectedRecords: number;
}

export interface GrowthStep {
  /** Original position. Use its original binding when parent is null. */
  readonly position: number;
  /** A prior step and the child binding in its durable decision. */
  readonly parent: { readonly step: number; readonly side: "left" | "right" } | null;
  /** A candidate for a separate, authorized splitRange review. */
  readonly cut: { readonly at: RangeBoundary; readonly leftRecords: number; readonly rightRecords: number };
}

export interface GrowthDecision {
  readonly partition: RangePartition;
  readonly steps: readonly GrowthStep[];
}

export interface GrowthReview {
  readonly sample: RangeSample;
  readonly window: GrowthWindow;
  readonly runs: number;
  readonly peak: number;
  readonly affectedRecords: number;
  readonly affectedPositions: number;
  /** Decimal total for this binary schedule. It can exceed the safe integer range. Excludes other rows. */
  readonly recordCopies: string;
  /** Maximum copies per record. Minimal for this choice of final intervals. */
  readonly maxDepth: number;
  /** Non-forced median choices to bound work. Zero certifies least copies at that writer's minimum depth
   * for every original writer and the selected final positions. */
  readonly fixedSplits: number;
  readonly loads: readonly (RangeOccupancy & { readonly position: number })[];
  /** Only the additional boundaries. Existing boundaries stay in place. */
  readonly boundaries: readonly (RangeRank & { readonly position: number })[];
  /** First obstruction to packing at one unit less. */
  readonly rejected: {
    readonly limit: number;
    readonly reason: "record" | "positions" | "movement";
    readonly position: number;
    readonly through: number;
    readonly nextWeight: number;
    /** Records in positions already known to require a subdivision, including this one. */
    readonly affectedRecords: number;
  };
  bind(sample: RangeSample, evidence: Iterable<RangeEvidence>): GrowthDecision;
}

// Plan a height-minimal binary tree for each affected writer. Across m final
// positions, no binary subdivision can have worst depth below ceil(log2 m).
function schedule(sample: RangeSample, current: RangeDirectory,
                  loads: GrowthReview["loads"], ranks: GrowthReview["boundaries"]) {
  const order: { position: number; parent: GrowthStep["parent"]; mark: number; left: number; right: number }[] = [];
  const pivots: number[] = [];
  let maxDepth = 0, copies = 0n, fixedSplits = 0;
  function split(position: number, from: number, to: number, start: number, end: number,
                 depth: number, parent: GrowthStep["parent"]) {
    if (to === from + 1) { maxDepth = Math.max(depth, maxDepth); return; }
    const mid = pivots[order.length]!;
    // Of the gaps before mid, exactly position are retained older boundaries.
    const mark = mid - position - 1;
    const cut = ranks[mark]!;
    if (cut.position !== position || cut.rank <= start || cut.rank >= end) throw new Error("Invalid growth schedule");
    const step = order.length;
    copies += BigInt(end - start);
    order.push({ position, parent, mark, left: cut.rank - start, right: end - cut.rank });
    split(position, from, mid, start, cut.rank, depth + 1, { step, side: "left" });
    split(position, mid, to, cut.rank, end, depth + 1, { step, side: "right" });
  }
  let count = 0;
  for (let i = 0; i < loads.length;) {
    const position = loads[i]!.position, first = i, start = count;
    while (i < loads.length && loads[i]!.position === position) count += loads[i++]!.records;
    fixedSplits += copyOrder(loads, first, i, pivots);
    split(position, first, i, start, count, 0, null);
  }
  if (count !== sample.records || order.length !== ranks.length) throw new Error("Incomplete growth schedule");
  const resolve = bindRanks(sample, ranks, (i, prev, next) => {
    const { position } = ranks[i]!;
    if (current.locate(prev) !== position || current.locate(next) !== position) {
      throw new RangeError("Boundary neighbors must belong to the same original position");
    }
  });
  const bind: GrowthReview["bind"] = (source, evidence) => {
    const fresh = resolve(source, evidence).boundaries;
    const previous = current.partition.boundaries;
    const boundaries: RangeBoundary[] = [];
    let old = 0;
    for (let i = 0; i < fresh.length; i++) {
      while (old < ranks[i]!.position) boundaries.push(previous[old++]!);
      boundaries.push(fresh[i]!);
    }
    while (old < previous.length) boundaries.push(previous[old++]!);
    const { partition } = rangeDirectory({ ...current.partition, boundaries });
    const steps = order.map(({ position, parent, mark, left, right }) => ({
      position, parent, cut: { at: fresh[mark]!, leftRecords: left, rightRecords: right },
    }));
    return freezeJson({ partition, steps });
  };
  return { recordCopies: copies.toString(), maxDepth, fixedSplits, bind };
}

/**
 * Minimum peak under two independent limits, retaining all prior boundaries.
 * At that peak retire only mandatory positions. Greedily take their longest
 * feasible prefixes to minimize new positions and make each tie deterministic.
 * No change is made to a writer, private directory or admission budget.
 */
export function planRangeGrowth(control: RangeSample, input: GrowthWindow, ordered: Iterable<WeightRun>): GrowthReview {
  const sample = sampleCopy(control);
  return indexedGrowth(sample, input, () => loadIndex(sample, ordered));
}

export function indexedGrowth(sample: RangeSample, input: GrowthWindow, open: () => WeightIndex): GrowthReview {
  const { current: source, occupancy: rows, maxPositions, maxAffectedRecords } = input;
  const current = rangeDirectory(source);
  checkCount(maxPositions);
  if (current.partition.appId !== sample.appId || current.partition.prefix !== sample.prefix ||
      !Number.isSafeInteger(maxAffectedRecords) || maxAffectedRecords < 0 || maxPositions < current.size ||
      !Array.isArray(rows) || rows.length !== current.size) throw new RangeError("Inconsistent growth window");
  const occupancy: RangeOccupancy[] = [];
  let n = 0, weight = 0, hi = 0;
  for (let i = 0; i < current.size; i++) {
    const { records, units } = rows[i];
    if (!(records === 0 && units === 0) && !accepted(records, units)) throw new RangeError("Invalid position load");
    n += records;
    weight += units;
    if (n > sample.records || weight > sample.units) throw new RangeError("Excess position totals");
    occupancy.push({ records, units });
    hi = Math.max(hi, units);
  }
  if (n !== sample.records || weight !== sample.units) throw new RangeError("Incomplete position totals");
  const window = freezeJson({ current: current.partition, occupancy, maxPositions, maxAffectedRecords });
  const { runs, largest, pack, unitsBefore, weightAt } = open();
  let start = 0, before = 0;
  for (const row of occupancy) {
    start += row.records;
    before += row.units;
    if (unitsBefore(start) !== before) throw new RangeError("Position disagrees with ordered weights");
  }

  const loads: (RangeOccupancy & { position: number })[] = [];
  const boundaries: (RangeRank & { position: number })[] = [];
  function test(limit: number, record = false) {
    let positions = current.size, affectedRecords = 0, affectedPositions = 0;
    let rank = 0, used = 0;
    for (let position = 0; position < occupancy.length; position++) {
      const { records, units } = occupancy[position]!;
      const stop = rank + records, total = used + units;
      if (units <= limit) {
        if (record) loads.push({ records, units, position });
      } else {
        affectedPositions++;
        affectedRecords += records;
        if (affectedRecords > maxAffectedRecords) {
          return { ok: false as const, rejected: { limit, reason: "movement" as const, position, through: rank,
            nextWeight: weightAt(rank), affectedRecords } };
        }
        // Reserve one position for every untouched or unexamined interval.
        const available = maxPositions - positions + 1;
        const result = pack(limit, available, record ? (load, end, cumulative) => {
          loads.push({ ...load, position });
          if (end < stop) boundaries.push({ position, rank: end, unitsBefore: cumulative,
            previousWeight: weightAt(end-1), nextWeight: weightAt(end) });
        } : undefined, rank, used, stop, total);
        if (result.covered.records < stop) {
          const reason = result.nextWeight > limit ? "record" as const : "positions" as const;
          return { ok: false as const, rejected: { limit, reason, position, through: result.covered.records,
            nextWeight: result.nextWeight, affectedRecords } };
        }
        positions += result.positions - 1;
      }
      rank = stop;
      used = total;
    }
    return { ok: true as const, affectedPositions, affectedRecords };
  }
  let lo = Math.max(largest, ceiling(BigInt(sample.units), BigInt(maxPositions)));
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (test(mid).ok) hi = mid;
    else lo = mid + 1;
  }
  const feasible = test(lo, true), below = test(lo-1);
  if (!feasible.ok || below.ok) throw new Error("Inconsistent growth decision");
  const { affectedPositions, affectedRecords } = feasible;
  return freezeJson({ sample, window, runs, peak: lo, affectedRecords, affectedPositions, loads, boundaries,
    rejected: below.rejected, ...schedule(sample, current, loads, boundaries) });
}
