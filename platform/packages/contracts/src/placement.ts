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
export const OBJECT_URN_PATTERN = /^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$/;

export interface ParsedUrn {
  app: string;
  kind: string;
  id: string;
}

export function parseUrn(urn: string): ParsedUrn | null {
  const m = OBJECT_URN_PATTERN.exec(urn);
  if (!m || m[1]!.length > MAX_SLUG_LENGTH) return null;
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
