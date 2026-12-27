/** Offline reconstruction of a private cut. Never grants permission to serve. */
import { canonicalJson, OwnerBinding, WriterJoin, WriterSplit, type WriterBinding, type WriterPair } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import { indexed, startOf, type WriterIndex } from "./owner-range.js";
import { maximum } from "./range-map.js";
import { compare } from "./range-order.js";

export type WriterChange = WriterSplit | WriterJoin;

export interface WriterHistory extends WriterIndex {
  /** Only exact, active siblings. A proposal, subject to verification at each file. */
  readonly pairs: readonly WriterPair[];
}

// Preserve the actual retired branch, even if its original children have
// since been split and consolidated. Equal boundaries do not prove kinship.
interface Place {
  binding: WriterBinding;
  parent?: Place;
  side?: "left" | "right";
}

function same(a: WriterBinding, b: WriterBinding) {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * Replay immutable decisions from a trusted prefix root or subtree, in any
 * presentation order. A join is stored twice. Identical copies have one effect.
 * A caller recovering ambiguous storage must independently check both files.
 * Start a new history at a verified replacement root on return to one file.
 */
export function replayWriters(root: OwnerBinding, changes: readonly WriterChange[] = []): WriterHistory {
  const anchor = freezeJson(OwnerBinding.parse(root));
  const limit = 2 * (maximum - 1);
  if (!Array.isArray(changes) || changes.length > 2 * limit) throw new RangeError("Writer history too large");
  const pending = new Map<string, WriterChange>();
  const repeated = new Set<string>();
  let unique = 0;
  for (const raw of changes) {
    const decision = freezeJson("joinVersion" in raw ? WriterJoin.parse(raw) : WriterSplit.parse(raw));
    if ("joinVersion" in decision) {
      const { left: a, right: b } = decision.pair;
      const left = pending.get(a.ownerId), right = pending.get(b.ownerId);
      if (left || right) {
        if (left && left === right && !repeated.has(a.ownerId) && canonicalJson(left) === canonicalJson(decision)) {
          repeated.add(a.ownerId);
          continue;
        }
        throw new TypeError("Conflicting writer retirements");
      }
      pending.set(a.ownerId, decision);
      pending.set(b.ownerId, decision);
    } else {
      const id = decision.parent.ownerId;
      if (pending.has(id)) throw new TypeError("Conflicting writer retirements");
      pending.set(id, decision);
    }
    if (++unique > limit) throw new RangeError("Writer history too large");
  }

  // Fire a join when its second live side arrives. The stack contains only
  // newly produced bindings and handles the deepest allowed history iteratively.
  const stack: Place[] = [{ binding: anchor }];
  const seen = new Set<string>();
  const active = new Map<string, Place>();
  while (stack.length) {
    const place = stack.pop()!;
    const id = place.binding.ownerId;
    if (seen.has(id.toLowerCase())) throw new TypeError("Writer identity reused");
    seen.add(id.toLowerCase());
    active.set(id, place);
    const update = pending.get(id);
    if (!update) continue;
    if ("splitVersion" in update) {
      if (!same(update.parent, place.binding)) throw new TypeError("Inconsistent split source");
      active.delete(id);
      pending.delete(id);
      stack.push({ parent: place, side: "right", binding: update.right },
                 { parent: place, side: "left", binding: update.left });
      continue;
    }
    const { pair, target } = update;
    const left = active.get(pair.left.ownerId), right = active.get(pair.right.ownerId);
    if (!left || !right) continue;
    const prior = left.parent;
    if (!prior || prior !== right.parent || left.side !== "left" || right.side !== "right" ||
        !same(prior.binding, pair.parent) || !same(left.binding, pair.left) || !same(right.binding, pair.right)) {
      throw new TypeError("Join requires two current leaves of the same split");
    }
    for (const input of [pair.left.ownerId, pair.right.ownerId]) {
      active.delete(input);
      pending.delete(input);
    }
    stack.push({ ...prior, binding: target });
  }
  if (pending.size) throw new TypeError("Unattached writer decisions");
  if (active.size > maximum) throw new RangeError("Writer directory too large");
  const sorted = [...active.values()].map(p => ({ ...p, first: startOf(p.binding) }))
    .sort((a, b) => compare(a.first, b.first));
  const pairs: WriterPair[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!, b = sorted[i]!;
    if (a.parent && a.parent === b.parent && a.side === "left" && b.side === "right") {
      pairs.push(Object.freeze({ parent: a.parent.binding, left: a.binding, right: b.binding }));
    }
  }
  const index = indexed(anchor, sorted.map(p => p.binding));
  return Object.freeze({ ...index, pairs: Object.freeze(pairs) });
}
