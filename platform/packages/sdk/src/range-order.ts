import { cellPrefix, HOME_BITS, MAX_SLUG_LENGTH, SLUG_PATTERN_SOURCE } from "@admetos/contracts/placement";
import { homeOf, type RecordAddress } from "./geometry.js";
import { isObject } from "./json.js";

/** One inclusive lower bound. A bare home precedes every exact key in it. Keep boundaries private. */
export type RangeBoundary = Readonly<{ home: number; orgId?: never; subject?: never }> | RecordAddress;

const slug = new RegExp(SLUG_PATTERN_SOURCE);
export function validName(s: unknown): s is string {
  return typeof s === "string" && s.length <= MAX_SLUG_LENGTH && slug.test(s);
}

export function limits(appId: string, prefix: string) {
  if (!validName(appId) || !cellPrefix(prefix)) throw new TypeError("Invalid range scope");
  const width = 2 ** (HOME_BITS - prefix.length);
  const start = prefix ? parseInt(prefix, 2) * width : 0;
  return { start, end: start + width };
}

/** Validate the address claimed by the caller, including application and v1 home. */
export function checkRecord(appId: string, point: RecordAddress) {
  if (!point || typeof point.subject !== "string" || !point.subject.startsWith("urn:admetos:" + appId + ":") ||
      homeOf(point.orgId, point.subject) !== point.home) throw new TypeError("Unexpected record address");
}

export function copyBound(appId: string, value: RangeBoundary): RangeBoundary {
  if (!isObject(value) || !Number.isSafeInteger(value.home)) throw new TypeError("Invalid range boundary");
  const n = Object.keys(value).length;
  if (n === 1 && Object.hasOwn(value, "home")) return Object.freeze({ home: value.home });
  const { home, orgId, subject } = value;
  if (n !== 3 || typeof orgId !== "string" || typeof subject !== "string" ||
      !Object.hasOwn(value, "orgId") || !Object.hasOwn(value, "subject") || !Object.hasOwn(value, "home")) {
    throw new TypeError("Expected a whole home or complete record address");
  }
  const record = Object.freeze({ home, orgId, subject });
  checkRecord(appId, record);
  return record;
}

/** Exact UTF-16 code-unit order. No locale, case folding, operation id or actor. */
export function compare(a: RangeBoundary, b: RangeBoundary): number {
  if (a.home !== b.home) return a.home - b.home;
  if (a.orgId === undefined) return b.orgId === undefined ? 0 : -1;
  if (b.orgId === undefined) return 1;
  if (a.orgId !== b.orgId) return a.orgId < b.orgId ? -1 : 1;
  return a.subject === b.subject ? 0 : a.subject < b.subject ? -1 : 1;
}

export function position(boundaries: readonly RangeBoundary[], point: RecordAddress) {
  let lo = 0, hi = boundaries.length;
  while (lo < hi) {
    const mid = (hi + lo) >>> 1;
    if (compare(point, boundaries[mid]!) < 0) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
