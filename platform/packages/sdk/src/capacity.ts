import { HOME_BITS, MAX_CELL_SPLITS } from "@admetos/contracts/placement";
import { geometry, type Geometry } from "./geometry.js";

export interface CapacityWindow {
  /** Positive, additive units over one closed interval. All ceilings use those same units. */
  capacity: number;
  /** Independent control totals, including only positive home rows in the row count. */
  expectedHomes: number;
  expectedUnits: number;
  /** Explicit maximum number of new binary splits in this review. */
  maxNewSplits: number;
}

export interface CapacityStats {
  homes: number;
  units: number;
  peakBefore: number;
  /** Best peak after splitting overloaded nodes down to the first adequate leaf or single home. */
  peakAfter: number;
  requiredSplits: number;
  overloadedHomes: number;
  /** At most eight home numbers. Inspect local data separately before acting. */
  examples: readonly number[];
}

export type CellPlan =
  | { kind: "hold"; reason: "incomplete"; homes: number; units: number }
  | { kind: "hold"; reason: "overloaded_home" | "change_limit" | "layout_limit"; stats: CapacityStats }
  | { kind: "fits"; stats: CapacityStats }
  | { kind: "review"; stats: CapacityStats; expectedRevision: number; proposed: Geometry };

const limit = 2 ** HOME_BITS;
const code = (prefix: string) => parseInt("1" + prefix, 2);
const bits = (code: number) => code.toString(2).slice(1);

/**
 * Stream one sorted positive row per home. The caller supplies an authoritative
 * snapshot and independent totals. Totals detect truncation, not dishonesty.
 * This is offline advice and never reconfigures a running app.
 *
 * An overloaded prefix must split in every feasible refinement: retaining
 * it as a leaf already exceeds capacity. Below an adequate leaf, nonnegative
 * demand makes new splits unnecessary. A single overloaded home is terminal.
 * Fold siblings as their ranges close, retaining one path plus bounded exceptions.
 */
export function capacitySurvey(current: Geometry, window: CapacityWindow) {
  const { depth, revision, splits } = geometry(current.layout).layout;
  const { capacity, expectedHomes, expectedUnits, maxNewSplits } = window;
  if (![capacity, expectedHomes, expectedUnits, maxNewSplits].every(Number.isSafeInteger) ||
      capacity < 1 || expectedHomes < 0 || expectedHomes > limit || expectedUnits < expectedHomes ||
      (expectedHomes === 0 && expectedUnits !== 0) || maxNewSplits < 0 || maxNewSplits > MAX_CELL_SPLITS) {
    throw new RangeError("Invalid capacity window");
  }
  const existing = new Set(splits.map(code));
  const added: number[] = [];
  const examples: number[] = [];
  const weight = new Float64Array(HOME_BITS + 1);
  const before = new Float64Array(HOME_BITS + 1);
  const after = new Float64Array(HOME_BITS + 1);
  let previous = -1, homes = 0, units = 0, overloadedHomes = 0, requiredSplits = 0;
  let closed = false;

  // Every descendant is closed before its parent. A binary leading one
  // encodes the length as well as the prefix, so 0, 00 and the root differ.
  function close(level: number) {
    const demand = weight[level]!;
    const prefix = (1 << level) + (previous >>> (HOME_BITS - level));
    const internal = level < depth || existing.has(prefix);
    const split = !internal && demand > capacity && level < HOME_BITS;
    if (split && ++requiredSplits <= maxNewSplits) added.push(prefix);
    const peakBefore = internal ? before[level]! : demand;
    const peakAfter = internal || split ? after[level]! : demand;
    if (!level) {
      before[0] = peakBefore;
      after[0] = peakAfter;
      return;
    }
    const parent = level - 1;
    weight[parent] = weight[parent]! + demand;
    before[parent] = Math.max(before[parent]!, peakBefore);
    after[parent] = Math.max(after[parent]!, peakAfter);
    weight[level] = before[level] = after[level] = 0;
  }

  function add(home: number, demand: number) {
    if (closed) throw new Error("Capacity survey is closed");
    if (!Number.isSafeInteger(home) || home <= previous || home >= limit ||
        !Number.isSafeInteger(demand) || demand < 1 || !Number.isSafeInteger(units + demand)) {
      closed = true;
      throw new RangeError("Expected sorted distinct homes with positive safe integer demand");
    }
    if (previous >= 0) {
      const common = Math.clz32(previous ^ home) - (32 - HOME_BITS);
      for (let at = HOME_BITS; at > common; at--) close(at);
    }
    homes++;
    units += demand;
    if (demand > capacity) {
      overloadedHomes++;
      if (examples.length < 8) examples.push(home);
    }
    weight[HOME_BITS] = demand;
    previous = home;
  }

  function finish(): CellPlan {
    if (closed) throw new Error("Capacity survey is closed");
    closed = true;
    if (homes !== expectedHomes || units !== expectedUnits) return { kind: "hold", reason: "incomplete", homes, units };
    if (previous >= 0) for (let at = HOME_BITS; at >= 0; at--) close(at);
    const stats = Object.freeze({
      homes, units, peakBefore: before[0]!, peakAfter: after[0]!, requiredSplits,
      overloadedHomes, examples: Object.freeze(examples),
    });
    if (overloadedHomes) return { kind: "hold", reason: "overloaded_home", stats };
    if (requiredSplits > maxNewSplits) return { kind: "hold", reason: "change_limit", stats };
    if (!requiredSplits) return { kind: "fits", stats };

    // Encode fully split levels implicitly. The set of leaves is unchanged.
    const all = [...existing, ...added];
    const counts = new Uint32Array(HOME_BITS);
    for (const prefix of all) {
      const at = 31 - Math.clz32(prefix);
      counts[at] = counts[at]! + 1;
    }
    let base = depth;
    while (base < HOME_BITS && counts[base] === 2 ** base) base++;
    const exceptions = all.filter((prefix) => prefix >= 2 ** base);
    if (exceptions.length > MAX_CELL_SPLITS || revision === Number.MAX_SAFE_INTEGER) {
      return { kind: "hold", reason: "layout_limit", stats };
    }
    const proposed = geometry({ geometryVersion: 1, revision: revision + 1, depth: base, splits: exceptions.map(bits) });
    return { kind: "review", expectedRevision: revision, proposed, stats };
  }

  return { add, finish };
}
