/**
 * Versioned facts for a private, immutable writer tree. Version 1 splits a
 * prefix. Version 2 keeps that prefix and refines a half-open interval.
 */
import { canonicalJson, OwnerBinding, RangeBinding, WriterSplit, type WriterBinding } from "@admetos/contracts";
export { RangeBinding, RangeCut, RangeSplit, WriterBinding, WriterSplit } from "@admetos/contracts";
import type { RecordAddress } from "./geometry.js";
import { freezeJson } from "./json.js";
import { maximum, rangeDirectory, type RangePartition } from "./range-map.js";
import { compare, limits, type RangeBoundary } from "./range-order.js";

export interface WriterIndex {
  /** Private lower bounds in the same order as leaves. Use for subsequent growth reviews. */
  readonly partition: RangePartition;
  readonly leaves: readonly WriterBinding[];
  locate(point: RecordAddress): WriterBinding;
}

function interval(parent: WriterBinding) {
  if (parent.ownerVersion === 2) return parent;
  return { anchorId: parent.ownerId, lower: null, upper: null };
}

export function rangeChild(parent: WriterBinding, at: RangeBoundary, side: "left" | "right", ownerId: string) {
  const { anchorId, lower, upper } = interval(parent);
  return freezeJson(RangeBinding.parse({
    ...parent, ownerVersion: 2, ownerId, anchorId,
    lower: side === "left" ? lower : at, upper: side === "right" ? upper : at,
  }));
}

/** Test an already verified address in the writer's prefix. */
export function inside(binding: WriterBinding, point: RecordAddress) {
  return binding.ownerVersion === 1 || ((!binding.lower || compare(binding.lower, point) <= 0) &&
    (!binding.upper || compare(point, binding.upper) < 0));
}

/**
 * Compose up to 65,536 writers from a trusted v1 root or subtree. Replays
 * parent relations, not timestamps. Missing decisions can give a stale view.
 * Only the exact binding in the selected file can permit a transaction.
 */
export function writerIndex(root: OwnerBinding, changes: readonly WriterSplit[] = []): WriterIndex {
  const anchor = freezeJson(OwnerBinding.parse(root));
  if (!Array.isArray(changes) || changes.length >= maximum) throw new RangeError("Writer directory too large");
  const pending = new Map<string, WriterSplit>();
  for (const entry of changes) {
    const decision = freezeJson(WriterSplit.parse(entry));
    const id = decision.parent.ownerId;
    if (pending.has(id)) throw new TypeError("More than one decision for the same writer");
    pending.set(id, decision);
  }
  // Visit left before right, even at maximum depth. Never recurse through an
  // operator-supplied sequence of cuts.
  const leaves: WriterBinding[] = [];
  const ids = new Set<string>();
  const stack: WriterBinding[] = [anchor];
  while (stack.length) {
    const leaf = stack.pop()!;
    const id = leaf.ownerId.toLowerCase();
    if (ids.has(id)) throw new TypeError("Writer identity reused");
    ids.add(id);
    const change = pending.get(leaf.ownerId);
    if (!change) { leaves.push(leaf); continue; }
    if (canonicalJson(change.parent) !== canonicalJson(leaf)) throw new TypeError("Inconsistent parent binding");
    pending.delete(leaf.ownerId);
    stack.push(change.right, change.left);
  }
  if (pending.size) throw new TypeError("Unattached writer decisions");
  return indexed(anchor, leaves);
}

export function startOf(leaf: WriterBinding): RangeBoundary {
  return (leaf.ownerVersion === 2 && leaf.lower) || { home: limits(leaf.appId, leaf.prefix).start };
}

/** Internal. The caller proves lineage, coverage and order before constructing a lookup. */
export function indexed(anchor: OwnerBinding, leaves: WriterBinding[]): WriterIndex {
  const { appId, prefix } = anchor;
  const boundaries = leaves.slice(1).map(startOf);
  const directory = rangeDirectory({ rangeVersion: 1, appId, prefix, boundaries });
  return Object.freeze<WriterIndex>({
    leaves: Object.freeze(leaves), partition: directory.partition,
    locate(point) { return leaves[directory.locate(point)]!; },
  });
}
