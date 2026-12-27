/**
 * Private planning for a fixed number of writers. Planning has no authority
 * to move data, change admission limits or select a network endpoint.
 */
import { OPERATION_KEY_PATTERN_SOURCE } from "@admetos/contracts/placement";
import type { RecordAddress } from "./geometry.js";
import { freezeJson, isObject } from "./json.js";
import { checkRecord, compare, copyBound, limits, position, validName, type RangeBoundary } from "./range-order.js";

export type { RangeBoundary };
const maximum = 65_536;
const key = new RegExp(OPERATION_KEY_PATTERN_SOURCE);

export interface RangePartition {
  readonly rangeVersion: 1;
  readonly appId: string;
  /** An existing v1 physical prefix. Use "" for the whole application. */
  readonly prefix: string;
  /** Strictly increasing. Position zero starts at the beginning of the prefix. */
  readonly boundaries: readonly RangeBoundary[];
}

export interface RangeDirectory {
  readonly partition: RangePartition;
  readonly size: number;
  /** Recomputes the v1 address. The returned position is local to this partition. */
  locate(point: RecordAddress): number;
}

function shape(value: unknown, fields: readonly string[]) {
  if (!isObject(value) || Object.keys(value).length !== fields.length || !fields.every(k => Object.hasOwn(value, k))) {
    throw new TypeError("Unexpected range input");
  }
}

/** Snapshot a private, trusted partition. A directory is not proof of ownership. */
export function rangeDirectory(input: RangePartition): RangeDirectory {
  shape(input, ["rangeVersion", "appId", "prefix", "boundaries"]);
  const { rangeVersion, appId, prefix, boundaries: raw } = input;
  const { start, end } = limits(appId, prefix);
  if (rangeVersion !== 1 || !Array.isArray(raw) || raw.length >= maximum) {
    throw new TypeError("Invalid range partition");
  }
  const boundaries: RangeBoundary[] = [];
  let prior: RangeBoundary = { home: start };
  for (let i = 0; i < raw.length; i++) {
    const point = copyBound(appId, raw[i]);
    if (point.home >= end || compare(prior, point) >= 0) throw new RangeError("Invalid or unordered boundary");
    boundaries.push(point);
    prior = point;
  }
  const partition = Object.freeze({ rangeVersion, appId, prefix, boundaries: Object.freeze(boundaries) });
  return Object.freeze<RangeDirectory>({
    partition, size: boundaries.length + 1,
    locate({ orgId, subject, home }) {
      const point = { orgId, subject, home };
      checkRecord(appId, point);
      if (home < start || home >= end) throw new RangeError("Address outside this partition");
      return position(boundaries, point);
    },
  });
}

export interface RangeLoad {
  /** Positive number of distinct exact (workspace, subject) keys. */
  readonly records: number;
  /** Sum of positive safe integer weights. Use one unit per record for a count balance. */
  readonly units: number;
}

export interface RangeSample extends RangeLoad {
  readonly appId: string;
  readonly prefix: string;
  readonly domain: string;
  /** Identifier of one closed, trusted observation, shared by both passes. */
  readonly snapshot: string;
}

export interface HomeLoad extends RangeLoad { readonly home: number }
export interface RecordLoad extends RecordAddress { readonly units: number }

export interface RangePlan {
  readonly sample: RangeSample;
  readonly requested: number;
  readonly resolution: "home" | "record";
  readonly partition: RangePartition;
  /** Nonempty positions, possibly fewer than requested. */
  readonly loads: readonly RangeLoad[];
  /** A lower bound on peak units, even for an unconstrained assignment at this resolution. */
  readonly peakLowerBound: number;
  readonly peak: number;
  /** Ceiling of the largest absolute cumulative error over ALL requested boundaries. */
  readonly maximumError: number;
}

export interface RangeSurvey {
  readonly whole: RangePlan;
  /** Only these homes need exact keys. Read them from the original observation in the same order. */
  readonly detail: readonly HomeLoad[];
  /** Within each requested home order rows by workspace id, then subject, comparing UTF-16 units. */
  refine(sample: RangeSample, rows: Iterable<RecordLoad>): RangePlan;
}

function positive(n: number) { return Number.isSafeInteger(n) && n > 0; }
function accepted(records: number, units: number) {
  return positive(records) && Number.isSafeInteger(units) && units >= records;
}
function ceiling(a: bigint, b: bigint) { return Number((a + b - 1n) / b); }

function sampleCopy(input: RangeSample) {
  shape(input, ["appId", "prefix", "domain", "snapshot", "records", "units"]);
  const { appId, prefix, domain, snapshot, records, units } = input;
  limits(appId, prefix);
  if (!validName(domain) || typeof snapshot !== "string" || !key.test(snapshot) || !accepted(records, units)) {
    throw new TypeError("Invalid range sample");
  }
  return Object.freeze({ appId, prefix, domain, snapshot, records, units });
}

interface Mark {
  readonly bound: RangeBoundary;
  readonly records: number;
  readonly units: number;
}
interface Need {
  readonly row: HomeLoad;
  readonly before: RangeLoad;
  readonly first: number;
  readonly stop: number;
}

function evaluate(sample: RangeSample, requested: number, resolution: RangePlan["resolution"],
                  marks: readonly Mark[], peakLowerBound: number): RangePlan {
  const boundaries: RangeBoundary[] = [], loads: RangeLoad[] = [];
  const scale = BigInt(requested), total = BigInt(sample.units);
  let previous = 0, weight = 0, peak = 0, deviation = 0n;
  function add(records: number, units: number) {
    if (records === previous && units === weight) return; // coincident targets
    const load = { records: records - previous, units: units - weight };
    if (!accepted(load.records, load.units)) throw new RangeError("Inconsistent range counts");
    loads.push(load);
    previous = records;
    weight = units;
    peak = Math.max(peak, load.units);
  }
  for (let i = 0; i < marks.length; i++) {
    const mark = marks[i]!;
    const error = BigInt(mark.units) * scale - BigInt(i + 1) * total;
    if (error > deviation) deviation = error;
    if (-error > deviation) deviation = -error;
    if (mark.units > weight && mark.units < sample.units) boundaries.push(mark.bound);
    add(mark.records, mark.units);
  }
  add(sample.records, sample.units);
  const { partition } = rangeDirectory({ rangeVersion: 1, appId: sample.appId, prefix: sample.prefix, boundaries });
  if (loads.length !== partition.boundaries.length + 1 || peak < peakLowerBound) throw new RangeError("Invalid range result");
  return freezeJson({ sample, requested, resolution, partition, loads, peakLowerBound, peak, maximumError: ceiling(deviation, scale) });
}

/**
 * One streaming pass over nonempty homes of one closed sample in increasing
 * address order. Each ideal rank j*total/requested snaps to its closest
 * achievable prefix load. Exact ties choose the smaller prefix. Intermediates
 * use integers even when total*requested is outside Number's exact range.
 */
export function rangeSurvey(control: RangeSample, requested: number, homes: Iterable<HomeLoad>): RangeSurvey {
  const sample = sampleCopy(control);
  const { start, end } = limits(sample.appId, sample.prefix);
  if (!positive(requested) || requested > maximum) throw new RangeError("Expected 1 to 65536 destinations");
  const marks: Mark[] = [], needs: Need[] = [];
  const scale = BigInt(requested), total = BigInt(sample.units);
  const mean = ceiling(total, scale);
  let seen = 0, weight = 0, previous = start - 1, homePeak = mean, lower = mean;
  let j = 1, target = total, next = mean;
  for (const { home, records, units } of homes) {
    if (!Number.isSafeInteger(home) || home <= previous || home >= end || !accepted(records, units)) {
      throw new RangeError("Invalid, repeated or unordered home");
    }
    const count = seen + records, sum = weight + units;
    if (count > sample.records || sum > sample.units) throw new RangeError("Sample totals exceeded");
    homePeak = Math.max(homePeak, units);
    // A lower bound on a record in each home. Avoid floating point near a large integer.
    if (units > lower) lower = Math.max(lower, ceiling(BigInt(units), BigInt(records)));
    if (j < requested && sum >= next) {
      const first = marks.length, right = BigInt(sum) * scale;
      const midpoint = BigInt(weight) * scale + right;
      let stop = first;
      while (j < requested && target <= right) {
        marks.push(2n * target <= midpoint ?
          { bound: { home }, records: seen, units: weight } :
          { bound: { home: home + 1 }, records: count, units: sum });
        if (target < right) stop++;
        target = BigInt(++j) * total;
      }
      // A target precisely on a home edge needs no extra information.
      if (stop > first && records > 1) needs.push({
        row: { home, records, units }, before: { records: seen, units: weight }, first, stop,
      });
      if (j < requested) next = ceiling(target, scale);
    }
    previous = home;
    seen = count;
    weight = sum;
  }
  if (seen !== sample.records || weight !== sample.units || j !== requested) throw new RangeError("Incomplete observation");
  const whole = evaluate(sample, requested, "home", marks, homePeak);
  const detail = freezeJson(needs.map(n => n.row));
  return Object.freeze<RangeSurvey>({
    whole, detail,
    refine(source, rows) {
      const check = sampleCopy(source);
      if (Object.keys(sample).some(k => sample[k as keyof RangeSample] !== check[k as keyof RangeSample])) {
        throw new RangeError("Different range sample");
      }
      const exact = marks.slice();
      let index = 0, count = 0, sum = 0, at = 0, peakLowerBound = lower;
      let prior: RecordAddress | undefined;
      for (const { home, orgId, subject, units } of rows) {
        const task = needs[index];
        if (!task || task.row.home !== home || !positive(units)) throw new RangeError("Unexpected record detail");
        const point = { home, orgId, subject };
        checkRecord(sample.appId, point);
        if (prior && compare(prior, point) >= 0) throw new RangeError("Repeated or unordered record");
        prior = point;
        if (!count) at = task.first;
        if (sum + units > task.row.units) throw new RangeError("Excess record weight");
        // Compare the target to the midpoint between the prefix before this
        // record and the prefix after it. Waiting for the next row supplies
        // its exact lower bound without retaining any non-boundary keys.
        if (at < task.stop) {
          const before = task.before.units + sum;
          const midpoint = (2n * BigInt(before) + BigInt(units)) * scale;
          while (at < task.stop && 2n * BigInt(at + 1) * total <= midpoint) {
            exact[at++] = { bound: count ? point : { home }, records: task.before.records + count, units: before };
          }
        }
        count++;
        sum += units;
        peakLowerBound = Math.max(peakLowerBound, units);
        if (count === task.row.records) {
          if (sum !== task.row.units) throw new RangeError("Record weights do not match the home");
          while (at < task.stop) exact[at++] = {
            bound: { home: home + 1 }, records: task.before.records + count, units: task.before.units + sum,
          };
          index++;
          count = sum = 0;
        }
      }
      if (index !== needs.length) throw new RangeError("Missing record detail");
      return evaluate(sample, requested, "record", exact, peakLowerBound);
    },
  });
}
