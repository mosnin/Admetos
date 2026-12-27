/**
 * Private planning for a fixed number of writers. Planning has no authority
 * to move data, change admission limits or select a network endpoint.
 */
import { OPERATION_KEY_PATTERN_SOURCE } from "@admetos/contracts/placement";
import type { RecordAddress } from "./geometry.js";
import { isObject } from "./json.js";
import { checkRecord, compare, copyBound, limits, position, validName, type RangeBoundary } from "./range-order.js";

export type { RangeBoundary };
export const maximum = 65_536;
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

export interface RecordLoad extends RecordAddress { readonly units: number }

export function positive(n: number) { return Number.isSafeInteger(n) && n > 0; }
export function accepted(records: number, units: number) {
  return positive(records) && Number.isSafeInteger(units) && units >= records;
}
export function ceiling(a: bigint, b: bigint) { return Number((a + b - 1n) / b); }

export function sampleCopy(input: RangeSample) {
  shape(input, ["appId", "prefix", "domain", "snapshot", "records", "units"]);
  const { appId, prefix, domain, snapshot, records, units } = input;
  limits(appId, prefix);
  if (!validName(domain) || typeof snapshot !== "string" || !key.test(snapshot) || !accepted(records, units)) {
    throw new TypeError("Invalid range sample");
  }
  return Object.freeze({ appId, prefix, domain, snapshot, records, units });
}

export function matchSample(sample: RangeSample, source: RangeSample) {
  const check = sampleCopy(source);
  if (Object.keys(sample).some(k => sample[k as keyof RangeSample] !== check[k as keyof RangeSample])) {
    throw new RangeError("Different range sample");
  }
}

export function checkCount(requested: number) {
  if (!positive(requested) || requested > maximum) throw new RangeError("Expected 1 to 65536 destinations");
}
