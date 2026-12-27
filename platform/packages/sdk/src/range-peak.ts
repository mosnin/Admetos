import type { RecordAddress } from "./geometry.js";
import { freezeJson } from "./json.js";
import { checkRecord, compare, limits, type RangeBoundary } from "./range-order.js";
import { ceiling, checkCount, matchSample, positive, rangeDirectory, sampleCopy,
  type RangeLoad, type RangePartition, type RangeSample, type RecordLoad } from "./range-map.js";

/** Consecutive distinct records in private address order, each carrying weight units. */
export interface WeightRun {
  readonly records: number;
  readonly weight: number;
}

/** A boundary between ranks in the same closed observation. Zero-based rank of the next record. */
export interface RangeRank {
  readonly rank: number;
  readonly unitsBefore: number;
  readonly previousWeight: number;
  readonly nextWeight: number;
}

/** From the trusted ordered index of the sample. Adjacency and rank require a trustworthy source. */
export interface RangeEvidence {
  readonly rank: number;
  readonly unitsBefore: number;
  readonly previous: RecordLoad;
  readonly next: RecordLoad;
}

export interface PeakReview {
  readonly sample: RangeSample;
  readonly requested: number;
  readonly runs: number;
  /** Minimum possible largest weight in a contiguous partition with at most the requested positions. */
  readonly peak: number;
  /** Fewest positions at this peak. Earlier positions take the longest feasible prefix. */
  readonly loads: readonly RangeLoad[];
  readonly boundaries: readonly RangeRank[];
  /** Furthest feasible progress with one unit less. A record can itself exceed the limit. */
  readonly rejected: {
    readonly limit: number;
    readonly positions: number;
    readonly covered: RangeLoad;
    readonly nextWeight: number;
  };
  /** Resolve only the adjacent keys at the selected ranks. Returns no authority to serve. */
  bind(sample: RangeSample, evidence: Iterable<RangeEvidence>): RangePartition;
}

// Two 8-byte arrays per cumulative run index. Keep both work and memory
// bounded even if a broken source emits an endless series of short runs.
const maximumRuns = 2 ** 21;

export function loadIndex(sample: RangeSample, rows: Iterable<WeightRun>) {
  let ends = new Float64Array(256), sums = new Float64Array(256);
  let runs = 0, last = 0, count = 0, records = 0, units = 0, largest = 0;
  for (const row of rows) {
    const { records: length, weight } = row;
    if (++count > maximumRuns || !positive(length) || !positive(weight) ||
        length > sample.records - records || length*weight > sample.units - units) {
      throw new RangeError("Invalid or excessive weight runs");
    }
    if (weight !== last) {
      if (runs === ends.length) {
        const longer = new Float64Array(2*runs), heavier = new Float64Array(2*runs);
        longer.set(ends); heavier.set(sums);
        ends = longer; sums = heavier;
      }
      runs++;
      last = weight;
      largest = Math.max(largest, weight);
    }
    ends[runs-1] = records += length;
    sums[runs-1] = units += length*weight;
  }
  if (records !== sample.records || units !== sample.units) throw new RangeError("Incomplete weight runs");

  function lowerBound(arr: Float64Array, target: number) {
    let lo = 0, hi = runs;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (arr[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function rate(i: number) {
    return (sums[i]! - (i ? sums[i-1]! : 0)) / (ends[i]! - (i ? ends[i-1]! : 0));
  }
  function weightAt(rank: number) {
    return rate(lowerBound(ends, rank + 1));
  }
  function unitsBefore(rank: number) {
    if (!rank) return 0;
    const i = lowerBound(ends, rank);
    return sums[i]! - (ends[i]! - rank) * rate(i);
  }
  function through(target: number) {
    const i = lowerBound(sums, target);
    const before = i ? sums[i-1]! : 0;
    const start = i ? ends[i-1]! : 0;
    const weight = rate(i);
    const take = Number(BigInt(target - before) / BigInt(weight));
    return { records: start + take, units: before + take*weight };
  }
  return capacityIndex(sample, runs, largest, weightAt, unitsBefore, through);
}

export type WeightIndex = ReturnType<typeof capacityIndex>;

/** Common greedy step. A page index and a run index supply different exact inverse functions. */
export function capacityIndex(sample: RangeSample, runs: number, largest: number, weightAt: (rank: number) => number,
                    unitsBefore: (rank: number) => number, through: (limit: number) => RangeLoad) {
  const { records, units } = sample;
  function pack(limit: number, maximum: number, emit?: (load: RangeLoad, end: number, total: number) => void,
                first = 0, beforeFirst = 0, stop = records, beforeStop = units) {
    let n = first, used = beforeFirst, positions = 0;
    while (positions < maximum && n < stop) {
      const target = limit >= beforeStop - used ? beforeStop : used + limit;
      const { records: end, units: total } = target === beforeStop
        ? { records: stop, units: beforeStop } : through(target);
      if (end === n) break;
      emit?.({ records: end - n, units: total - used }, end, total);
      positions++;
      n = end;
      used = total;
    }
    return { limit, positions, covered: { records: n, units: used }, nextWeight: n < stop ? weightAt(n) : 0 };
  }
  return { runs, largest, pack, weightAt, unitsBefore };
}

// Capture only the selected ranks. The large run index must not survive the review.
export function bindRanks(control: RangeSample, boundaries: readonly RangeRank[],
  check?: (i: number, prev: RecordAddress, next: RecordAddress) => void): PeakReview["bind"] {
  const { appId, prefix } = control;
  const scope = limits(appId, prefix);
  function point(record: RecordLoad, weight: number) {
    const { home, orgId, subject, units } = record;
    const p = { home, orgId, subject };
    checkRecord(appId, p);
    if (units !== weight || home < scope.start || home >= scope.end) throw new RangeError("Inconsistent boundary evidence");
    return p;
  }
  return (sample, evidence) => {
    matchSample(control, sample);
    const selected: RangeBoundary[] = [];
    let last: RangeBoundary | undefined, priorRank = -1;
    for (const item of evidence) {
      const rank = boundaries[selected.length];
      if (!rank || item.rank !== rank.rank || item.unitsBefore !== rank.unitsBefore) {
        throw new RangeError("Unexpected boundary rank");
      }
      const prev = point(item.previous, rank.previousWeight), next = point(item.next, rank.nextWeight);
      if (compare(prev, next) >= 0 || (last && (priorRank + 1 === rank.rank ?
          compare(last, prev) !== 0 : compare(last, prev) >= 0))) throw new RangeError("Inconsistent boundary order");
      check?.(selected.length, prev, next);
      selected.push(prev.home === next.home ? next : { home: next.home });
      last = next;
      priorRank = rank.rank;
    }
    if (selected.length !== boundaries.length) throw new RangeError("Missing boundary evidence");
    return rangeDirectory({ rangeVersion: 1, appId, prefix, boundaries: selected }).partition;
  };
}

/**
 * Exact minimax contiguous ranges for one additive positive resource.
 * Supply at most 2^21 runs of records in (home, workspace, subject) order.
 * A run can span many homes. Its length never forces one physical group.
 */
export function minimizeRangePeak(control: RangeSample, requested: number, ordered: Iterable<WeightRun>): PeakReview {
  const sample = sampleCopy(control);
  checkCount(requested);
  return indexedPeak(sample, requested, loadIndex(sample, ordered));
}

export function indexedPeak(sample: RangeSample, requested: number, index: WeightIndex): PeakReview {
  const { runs, largest, pack, weightAt } = index;
  let lo = Math.max(largest, ceiling(BigInt(sample.units), BigInt(requested)));
  // At lo + largest - 1, every nonfinal greedy group has at least lo units.
  let hi = largest - 1 >= sample.units - lo ? sample.units : lo + (largest - 1);
  while (lo < hi) {
    const pivot = lo + Math.floor((hi - lo) / 2);
    if (pack(pivot, requested).covered.records === sample.records) hi = pivot;
    else lo = pivot + 1;
  }
  const boundaries: RangeRank[] = [], loads: RangeLoad[] = [];
  const accepted = pack(lo, requested, (load, rank, unitsBefore) => {
    loads.push(load);
    if (rank < sample.records) boundaries.push({
      rank, unitsBefore, previousWeight: weightAt(rank-1), nextWeight: weightAt(rank),
    });
  });
  const rejected = pack(lo - 1, requested);
  if (accepted.covered.records !== sample.records || rejected.covered.records >= sample.records) {
    throw new RangeError("Inconsistent range decision");
  }
  return freezeJson({ sample, requested, runs, peak: lo, loads, boundaries, rejected, bind: bindRanks(sample, boundaries) });
}
