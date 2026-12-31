/** Offline reconstruction of a private cut. Never grants permission to serve. */
import { canonicalJson, OwnerBinding, WriterJoin, WriterSplit, type WriterBinding, type WriterPair } from "@admetos/contracts";
import { freezeJson } from "./json.js";
import { indexed, startOf, type WriterIndex } from "./owner-range.js";
import { priceJoins, type JoinPlan, type JoinWindow } from "./owner-plan.js";
import { maximum } from "./range-map.js";
import { compare } from "./range-order.js";

export type WriterChange = WriterSplit | WriterJoin;

export interface WriterHistory extends WriterIndex {
  /** Only exact, active siblings. A proposal, subject to verification at each file. */
  readonly pairs: readonly WriterPair[];
  /** Minimize repeated target bytes at every attainable writer count. Proposals never move data. */
  planJoins(window: JoinWindow): JoinPlan;
}

export interface WriterRecovery {
  /** Count every binding visited, including both files of a join and all current writers. */
  maxFiles: number;
  /** Read writerChange on the actual file. Only an exact active binding may return null. */
  read(binding: WriterBinding): WriterChange | null;
}

const limit = 2 * (maximum - 1);
const fileLimit = 2 * limit + 1;

function parse(raw: WriterChange) {
  return freezeJson("joinVersion" in raw ? WriterJoin.parse(raw) : WriterSplit.parse(raw));
}

// Preserve the actual retired branch, even if its original children have
// since been split and consolidated. Equal boundaries do not prove kinship.
export interface Place {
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
  if (!Array.isArray(changes) || changes.length > 2 * limit) throw new RangeError("Writer history too large");
  const pending = new Map<string, WriterChange>();
  const repeated = new Set<string>();
  let unique = 0;
  for (const raw of changes) {
    const decision = parse(raw);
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

  const history = walk(anchor, fileLimit, ({ ownerId }) => {
    const fact = pending.get(ownerId);
    pending.delete(ownerId);
    return fact ?? null;
  });
  if (pending.size) throw new TypeError("Unattached writer decisions");
  return history;
}

/**
 * Walk a stopped, trusted installation from its original root. Visit each
 * expected file once. Before reading a join target, require the same decision
 * from both participants. No sampling, guesses from filenames or live cutover.
 */
export function recoverWriters(root: OwnerBinding, options: WriterRecovery): WriterHistory {
  const { maxFiles, read } = options;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) throw new RangeError("Expected a positive file budget");
  return walk(freezeJson(OwnerBinding.parse(root)), Math.min(maxFiles, fileLimit), binding => {
    const raw = read.call(options, binding);
    return raw === null ? null : parse(raw);
  });
}

// Execute a join only when both participants are present. Avoid recursive
// traversal even with a completely skewed history and a slow file reader.
function walk(anchor: OwnerBinding, budget: number, next: WriterRecovery["read"]): WriterHistory {
  const stack: Place[] = [{ binding: anchor }];
  const seen = new Set<string>();
  const active: Place[] = [];
  const waiting = new Map<string, { first: Place; change: WriterJoin }>();
  let changes = 0;
  while (stack.length) {
    const place = stack.pop()!;
    const id = place.binding.ownerId;
    if (seen.has(id.toLowerCase())) throw new TypeError("Writer identity reused");
    if (seen.size >= budget) throw new RangeError("Writer recovery exceeds file budget");
    seen.add(id.toLowerCase());
    const update = next(place.binding);
    const other = waiting.get(id);
    if (other && update !== other.change && canonicalJson(update) !== canonicalJson(other.change)) {
      throw new TypeError("Conflicting writer retirements");
    }
    if (!update) {
      active.push(place);
      if (active.length > maximum) throw new RangeError("Writer directory too large");
      continue;
    }
    if ("splitVersion" in update) {
      if (!same(update.parent, place.binding)) throw new TypeError("Inconsistent split source");
      if (++changes > limit) throw new RangeError("Writer history too large");
      stack.push({ parent: place, side: "right", binding: update.right },
                 { parent: place, side: "left", binding: update.left });
      continue;
    }
    const { pair, target } = update;
    const isLeft = pair.left.ownerId === id;
    if (!same(isLeft ? pair.left : pair.right, place.binding)) throw new TypeError("Inconsistent join source");
    if (!other) {
      const mate = isLeft ? pair.right.ownerId : pair.left.ownerId;
      if (waiting.has(mate) || seen.has(mate.toLowerCase())) throw new TypeError("Conflicting writer retirements");
      waiting.set(mate, { first: place, change: update });
      continue;
    }
    waiting.delete(id);
    const left = isLeft ? place : other.first, right = isLeft ? other.first : place;
    const prior = left.parent;
    if (!prior || prior !== right.parent || left.side !== "left" || right.side !== "right" ||
        !same(prior.binding, pair.parent)) {
      throw new TypeError("Join requires two current leaves of the same split");
    }
    if (++changes > limit) throw new RangeError("Writer history too large");
    stack.push({ ...prior, binding: target });
  }
  if (waiting.size) throw new TypeError("Unattached writer decisions");
  const sorted = active.map(p => ({ ...p, first: startOf(p.binding) }))
    .sort((a, b) => compare(a.first, b.first));
  const pairs: WriterPair[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1]!, b = sorted[i]!;
    if (a.parent && a.parent === b.parent && a.side === "left" && b.side === "right") {
      pairs.push(Object.freeze({ parent: a.parent.binding, left: a.binding, right: b.binding }));
    }
  }
  const index = indexed(anchor, sorted.map(p => p.binding));
  return Object.freeze({ ...index, pairs: Object.freeze(pairs),
    planJoins: (window: JoinWindow) => priceJoins(sorted, window) });
}
