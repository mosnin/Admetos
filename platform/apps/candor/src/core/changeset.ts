// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * Changesets: a reviewable diff of a trust page, an answer or evidence
 * metadata, proposed by a person or an agent and applied only when a person
 * approves it (ADR 0078 decision 7). The diff is structural and readable on
 * an approval screen.
 *
 * Changes from Atrium:
 * - Content is one of `trust_page`, `answer` or `evidence_meta` (the
 *   `changesets.target_kind` CHECK), not a form, flow or theme.
 * - Equality uses the platform's `canonicalJson`.
 * - The diff is bounded (`MAX_DIFF_LINES`, depth 32) so a hostile proposal
 *   cannot make the approval screen or the server do unbounded work.
 */
import { canonicalJson } from "@admetos/contracts";

export const CHANGESET_KINDS = ["trust_page", "answer", "evidence_meta"] as const;
export type ChangesetKind = (typeof CHANGESET_KINDS)[number];

export interface ChangesetContent {
  kind: ChangesetKind;
  targetId: string;
  baseVersion: number;
  after: unknown;
}

export interface DiffLine {
  kind: "add" | "remove" | "change";
  path: string;
  before?: unknown;
  after?: unknown;
}

export const MAX_DIFF_LINES = 2000;
const MAX_DEPTH = 32;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isIdArray = (v: unknown): v is { id: string }[] => Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === "string");

/** Structural diff by object key; arrays of `{id}` are matched by id, and a reorder is one line. */
export function diff(before: unknown, after: unknown): DiffLine[] {
  const out: DiffLine[] = [];
  walk(before, after, "", 0, out);
  return out.slice(0, MAX_DIFF_LINES);
}

function walk(before: unknown, after: unknown, path: string, depth: number, out: DiffLine[]): void {
  if (out.length >= MAX_DIFF_LINES) return;
  if (canonicalJson(before) === canonicalJson(after)) return;
  if (depth >= MAX_DEPTH) {
    out.push({ kind: "change", path: path || "(root)", before, after });
    return;
  }
  if (isIdArray(before) && isIdArray(after)) {
    const b = new Map(before.map((x) => [x.id, x]));
    const a = new Map(after.map((x) => [x.id, x]));
    for (const [k, v] of a) {
      if (!b.has(k)) out.push({ kind: "add", path: `${path}[${k}]`, after: v });
      else walk(b.get(k), v, `${path}[${k}]`, depth + 1, out);
    }
    for (const [k, v] of b) if (!a.has(k)) out.push({ kind: "remove", path: `${path}[${k}]`, before: v });
    const order = (xs: { id: string }[]) => xs.map((x) => x.id).filter((i) => a.has(i) && b.has(i)).join(",");
    if (order(before) !== order(after)) out.push({ kind: "change", path: `${path}(order)`, before: order(before), after: order(after) });
    return;
  }
  if (isObj(before) && isObj(after)) {
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const bv = before[k];
      const av = after[k];
      const p = path ? `${path}.${k}` : k;
      if (bv === undefined && av !== undefined) out.push({ kind: "add", path: p, after: av });
      else if (bv !== undefined && av === undefined) out.push({ kind: "remove", path: p, before: bv });
      else walk(bv, av, p, depth + 1, out);
    }
    return;
  }
  out.push({ kind: "change", path: path || "(root)", before, after });
}

export function summarizeDiff(lines: readonly DiffLine[]): string {
  const c = { add: 0, remove: 0, change: 0 };
  for (const l of lines) c[l.kind]++;
  return `${c.add} added, ${c.change} changed, ${c.remove} removed`;
}

/** A changeset applies only to the version it was made against; anything else is a conflict to re-propose. */
export function applies(content: ChangesetContent, currentVersion: number): boolean {
  return content.baseVersion === currentVersion;
}
