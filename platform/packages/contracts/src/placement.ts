// Dependency-free primitives for a routing Worker. Re-exported by the existing contracts.
export const HOME_BITS = 24;
export const MAX_CELL_SPLITS = 4096;
export const MAX_SLUG_LENGTH = 40;
// Share the wire grammars without sharing mutable RegExp instances or a schema runtime.
export const SLUG_PATTERN_SOURCE = "^[a-z][a-z0-9-]*[a-z0-9]$";
export const OPERATION_KEY_PATTERN_SOURCE = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$";
export const CELL_BITS = /^[01]*$/;

/** Two stable FNV-style lanes. For load distribution and cycle detection only. */
export function stableHashLanes(text: string): [number, number] {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return [h1, h2];
}

export function stableHash(text: string): string {
  const [h1, h2] = stableHashLanes(text);
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/**
 * `urn:admetos:<app>:<kind>:<id>`: the one name for a record, everywhere.
 * Five segments, so it never collides with an audience (`urn:admetos:app:<id>`,
 * four segments).
 */
export const OBJECT_URN_PATTERN = new RegExp(
  `^urn:admetos:([a-z][a-z0-9-]{0,${MAX_SLUG_LENGTH - 2}}[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$`,
);

export interface ParsedUrn {
  app: string;
  kind: string;
  id: string;
}

export function parseUrn(urn: string): ParsedUrn | null {
  if (typeof urn !== "string" || urn.length > 256) return null;
  const m = OBJECT_URN_PATTERN.exec(urn);
  if (!m) return null;
  return { app: m[1]!, kind: m[2]!, id: m[3]! };
}

/** The SDK accepts an immutable layout, including one from a previous geometry. */
export interface PlacementLayout {
  readonly geometryVersion: 1;
  readonly revision: number;
  readonly depth: number;
  readonly splits: readonly string[];
}

export function cellPrefix(value: unknown): value is string {
  return typeof value === "string" && value.length <= HOME_BITS && CELL_BITS.test(value);
}

/** Shared by the fast path and the schema. Split counts and path lengths are bounded before allocation. */
export function layoutIssue(value: PlacementLayout): { message: string; path: (string | number)[] } | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((k) => !["geometryVersion", "revision", "depth", "splits"].includes(k)) ||
      value.geometryVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      !Number.isSafeInteger(value.depth) || value.depth < 0 || value.depth > HOME_BITS ||
      !Array.isArray(value.splits) || value.splits.length > MAX_CELL_SPLITS) {
    return { message: "Expected a versioned cell layout", path: [] };
  }
  const { depth, splits } = value;
  const internal = new Set(splits);
  if (internal.size !== splits.length) return { message: "each split once", path: ["splits"] };
  for (const [i, prefix] of splits.entries()) {
    if (!cellPrefix(prefix) || prefix.length < depth || prefix.length === HOME_BITS ||
        (prefix.length > depth && !internal.has(prefix.slice(0, -1)))) {
      return { message: "split must refine the cut by one level", path: ["splits", i] };
    }
  }
}

export interface RecordAddress {
  readonly orgId: string;
  readonly subject: string;
  /** Placement hint. Always store, compare and authorize the full (orgId, subject). */
  readonly home: number;
}

export function checkWorkspace(orgId: string) {
  if (typeof orgId !== "string" || !orgId || orgId.length > 128 || /[\x00-\x1f\x7f]/u.test(orgId)) throw new TypeError("Invalid workspace id");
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

export const MAX_RANGE_POSITIONS = 65_536;

export interface RangePartition {
  readonly rangeVersion: 1;
  readonly appId: string;
  /** An existing v1 physical prefix. Use "" for the whole application. */
  readonly prefix: string;
  /** Strictly increasing. Position zero starts at the beginning of the prefix. */
  readonly boundaries: readonly RangeBoundary[];
}

/** One inclusive lower bound. A bare home precedes every exact key in it. Keep boundaries private. */
export type RangeBoundary = Readonly<{ home: number; orgId?: never; subject?: never }> | RecordAddress;

// A home-only bundle needs no slug parser. This fixed expression is side-effect free.
const slug = /* @__PURE__ */ new RegExp(SLUG_PATTERN_SOURCE);
export function placementName(s: unknown): s is string {
  return typeof s === "string" && s.length <= MAX_SLUG_LENGTH && slug.test(s);
}

export function rangeLimits(appId: string, prefix: string) {
  if (!placementName(appId) || !cellPrefix(prefix)) throw new TypeError("Invalid range scope");
  const width = 2 ** (HOME_BITS - prefix.length);
  const start = prefix ? parseInt(prefix, 2) * width : 0;
  return { start, end: start + width };
}

/** Validate the address claimed by the caller, including application and v1 home. */
export function checkRecordAddress(appId: string, point: RecordAddress) {
  if (!point || typeof point.subject !== "string" || !point.subject.startsWith("urn:admetos:" + appId + ":") ||
      homeOf(point.orgId, point.subject) !== point.home) throw new TypeError("Unexpected record address");
}

export function copyRangeBoundary(appId: string, value: RangeBoundary): RangeBoundary {
  if (!placementName(appId) || !value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Invalid range boundary");
  }
  const home = value.home;
  if (!Number.isSafeInteger(home) || home < 0 || home >= 2 ** HOME_BITS) throw new TypeError("Invalid range boundary");
  const n = Object.keys(value).length;
  if (n === 1 && Object.hasOwn(value, "home")) return Object.freeze({ home });
  const { orgId, subject } = value;
  if (n !== 3 || typeof orgId !== "string" || typeof subject !== "string" ||
      !Object.hasOwn(value, "orgId") || !Object.hasOwn(value, "subject") || !Object.hasOwn(value, "home")) {
    throw new TypeError("Expected a whole home or complete record address");
  }
  const record = Object.freeze({ home, orgId, subject });
  checkRecordAddress(appId, record);
  return record;
}

/** Exact UTF-16 code-unit order. No locale, case folding, operation id or actor. */
export function compareRangeBounds(a: RangeBoundary, b: RangeBoundary): number {
  if (a.home !== b.home) return a.home - b.home;
  if (a.orgId === undefined) return b.orgId === undefined ? 0 : -1;
  if (b.orgId === undefined) return 1;
  if (a.orgId !== b.orgId) return a.orgId < b.orgId ? -1 : 1;
  return a.subject === b.subject ? 0 : a.subject < b.subject ? -1 : 1;
}
