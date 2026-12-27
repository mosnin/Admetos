import {
  HOME_BITS, MAX_CELL_SPLITS, MAX_SLUG_LENGTH, SLUG_PATTERN_SOURCE, OPERATION_KEY_PATTERN_SOURCE, layoutIssue,
  type PlacementLayout,
} from "@admetos/contracts/placement";
import { freezeJson } from "./freeze.js";

const slug = new RegExp(SLUG_PATTERN_SOURCE);
const reference = new RegExp(OPERATION_KEY_PATTERN_SOURCE);
const validName = (s: unknown) => typeof s === "string" && s.length <= MAX_SLUG_LENGTH && slug.test(s);

/** A trusted minimum cut for this interval. Source revisions do not authorize transitions. */
export interface LayoutDemand {
  readonly appId: string;
  readonly domain: string;
  readonly snapshot: string;
  readonly start: number;
  readonly end: number;
  readonly required: PlacementLayout;
}

/** Positive integer costs in the same units. One unavoidable root cell is free. */
export interface LayoutPrices {
  readonly cell: number;
  readonly split: number;
  readonly merge: number;
}

export interface LayoutHistoryInput {
  readonly appId: string;
  readonly domain: string;
  readonly start: number;
  readonly end: number;
  readonly intervalMs: number;
  readonly initial: PlacementLayout;
  readonly prices: LayoutPrices;
  readonly windows: readonly LayoutDemand[];
}

export interface LayoutStepCost {
  readonly snapshot: string;
  readonly cells: number;
  readonly splits: number;
  readonly merges: number;
  /** Exceptions in a minimal encoding after folding complete levels. May exceed MAX_CELL_SPLITS. */
  readonly exceptions: number;
}

export interface LayoutScenario {
  readonly totalCost: number;
  readonly extraCellIntervals: number;
  readonly splits: number;
  readonly merges: number;
  readonly peakCells: number;
  readonly peakChanges: number;
  readonly unencodableIntervals: number;
  readonly steps: readonly LayoutStepCost[];
  /** Smallest encodable refinement of the last cut. No revision or authority to install it. */
  readonly final: {
    readonly kind: "exact" | "refined";
    readonly extraCells: number;
    readonly shape: { readonly depth: number; readonly splits: readonly string[] };
  };
}

export interface LayoutHistoryReview {
  readonly appId: string;
  readonly domain: string;
  readonly start: number;
  readonly end: number;
  readonly intervalMs: number;
  readonly prices: LayoutPrices;
  readonly initialCells: number;
  /** Use exactly the required cut at each step. */
  readonly immediate: LayoutScenario;
  /** Keep every split, including the initial ones. */
  readonly growOnly: LayoutScenario;
  /** Require only the current and past demands. Retire at the round-trip price. */
  readonly delayed: LayoutScenario;
  /** Least cost with complete information, before encoding and rollout constraints. */
  readonly hindsight: LayoutScenario;
}

interface Frame {
  depth: number;
  levels: (string[] | undefined)[];
}
interface Ledger {
  add: Int32Array;
  remove: Int32Array;
  tail: number;
}

function frame(layout: PlacementLayout): Frame {
  if (layoutIssue(layout)) throw new TypeError("Invalid required layout");
  const levels: Frame["levels"] = [];
  for (const prefix of layout.splits) (levels[prefix.length] ??= []).push(prefix);
  return { depth: layout.depth, levels };
}

function prepare(input: LayoutHistoryInput) {
  const { appId, domain, start, end, intervalMs, initial, prices, windows } = input;
  if (!validName(appId) || !validName(domain) ||
      !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end <= start ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 1 || !Array.isArray(windows) ||
      !windows.length || windows.length > 4096 || (end - start) % intervalMs !== 0 ||
      (end - start) / intervalMs !== windows.length ||
      ![prices?.cell, prices?.split, prices?.merge].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new TypeError("Expected a complete interval and positive integer prices");
  }
  const frames = [frame(initial)], snapshots: string[] = [], seen = new Set<string>();
  let keys = initial.splits.length;
  let at = start;
  for (const entry of windows) {
    if (!entry || entry.appId !== appId || entry.domain !== domain || entry.start !== at ||
        entry.end !== at + intervalMs || typeof entry.snapshot !== "string" ||
        !reference.test(entry.snapshot) || seen.has(entry.snapshot)) {
      throw new TypeError("Inconsistent layout history");
    }
    frames.push(frame(entry.required));
    keys += entry.required.splits.length;
    if (keys > 1_048_576) throw new RangeError("Too many explicit prefixes");
    at = entry.end;
    seen.add(entry.snapshot);
    snapshots.push(entry.snapshot);
  }
  return { frames, snapshots, prices: { cell: prices.cell, split: prices.split, merge: prices.merge } };
}

/**
 * At a level, all nodes are required whenever the uniform depth passes it.
 * Between those dates only explicit exceptions have individual histories.
 * Charge one gap per exception, and one weighted gap for every other node.
 * The initial date is 0. Charged dates are 1..n. The two sentinels are -1 and n+1.
 */
function countGaps(frames: Frame[], prices: LayoutPrices) {
  const n = frames.length - 1;
  // Number of spare intervals we can pay for strictly below a threshold.
  const spare = (price: bigint) => Math.min(n, Number((price - 1n) / BigInt(prices.cell)));
  const roundTrip = spare(BigInt(prices.split) + BigInt(prices.merge));
  const last = spare(BigInt(prices.merge));
  const ledger = (tail: number): Ledger => ({
    add: new Int32Array(n * HOME_BITS), remove: new Int32Array(n * HOME_BITS), tail,
  });
  const immediate = ledger(0), growOnly = ledger(n), delayed = ledger(roundTrip), hindsight = ledger(last);

  for (let h = 0; h < HOME_BITS; h++) {
    const recent = new Map<string, number>();
    let previous = -1;
    function gap(from: number, to: number, count: number) {
      if (!count || to === 0) return;
      const terminal = to > n;
      if (from < 0) {
        if (!terminal) {
          const key = (to - 1) * HOME_BITS + h;
          for (const log of [immediate, growOnly, delayed, hindsight]) log.add[key]! += count;
        }
        return;
      }
      const idle = to - from - 1;
      if (!idle) return;
      function retire(log: Ledger, keep: number) {
        log.remove[(from + keep) * HOME_BITS + h]! += count;
        if (!terminal) log.add[(to - 1) * HOME_BITS + h]! += count;
      }
      retire(immediate, 0);
      if (idle > roundTrip) retire(delayed, roundTrip);
      if (idle > (terminal ? last : roundTrip)) retire(hindsight, 0);
    }
    for (let t = 0; t <= n + 1; t++) {
      const row = frames[t];
      if (!row || h < row.depth) {
        gap(previous, t, 2 ** h - recent.size);
        for (const date of recent.values()) gap(date, t, 1);
        recent.clear();
        previous = t;
      } else {
        const prefixes = row.levels[h];
        if (!prefixes) continue;
        for (const p of prefixes) {
          gap(recent.get(p) ?? previous, t, 1);
          recent.set(p, t);
        }
      }
    }
  }
  return { immediate, growOnly, delayed, hindsight };
}

function finalCut(frames: Frame[], tail: number, active: Int32Array, cells: number): LayoutScenario["final"] {
  // Any baseline d requires an explicit entry for every still-required split
  // at depth d or greater. Increasing d can only add mandatory internal nodes.
  let depth = 0, exceptions = cells - 1;
  while (depth < HOME_BITS && (active[depth] === 2 ** depth || exceptions > MAX_CELL_SPLITS)) {
    exceptions -= active[depth]!;
    depth++;
  }
  // At the final date each policy is the union of a suffix of the demands.
  // Look up explicit names only after proving the selected set fits.
  const explicit = new Set<string>();
  for (let t = frames.length - 1 - tail; t < frames.length; t++) {
    const row = frames[t]!;
    if (row.depth > depth) throw new Error("Missing complete level");
    for (let h = depth; h < row.levels.length; h++) {
      const list = row.levels[h];
      if (list) for (const key of list) explicit.add(key);
    }
  }
  if (exceptions !== explicit.size) throw new Error("Inconsistent terminal cut");
  const extraCells = 2 ** depth + exceptions - cells;
  return {
    kind: extraCells ? "refined" : "exact", extraCells,
    shape: { depth, splits: [...explicit].sort() },
  };
}

function summarize(log: Ledger, frames: Frame[], snapshots: string[], prices: LayoutPrices): LayoutScenario {
  const steps: LayoutStepCost[] = [];
  const first = frames[0]!;
  const active = Int32Array.from({ length: HOME_BITS }, (_, h) =>
    h < first.depth ? 2 ** h : first.levels[h]?.length ?? 0);
  let extraCellIntervals = 0, splits = 0, merges = 0, peakCells = 0, peakChanges = 0, unencodableIntervals = 0;
  for (let t = 0; t < snapshots.length; t++) {
    let added = 0, retired = 0, open = 0, complete = 0;
    for (let h = 0; h < HOME_BITS; h++) {
      const at = t * HOME_BITS + h;
      added += log.add[at]!;
      retired += log.remove[at]!;
      const count = active[h]! + log.add[at]! - log.remove[at]!;
      if (count < 0 || count > 2 ** h) throw new Error("Inconsistent capacity counts");
      active[h] = count;
      open += count;
      if (count === 2 ** h) complete += count;
    }
    const exceptions = open - complete;
    if (exceptions > MAX_CELL_SPLITS) unencodableIntervals++;
    extraCellIntervals += open;
    splits += added;
    merges += retired;
    peakCells = Math.max(peakCells, open + 1);
    peakChanges = Math.max(peakChanges, added + retired);
    steps.push({ snapshot: snapshots[t]!, cells: open + 1, splits: added, merges: retired, exceptions });
  }
  // All counts fit 24 bits per interval and at most 4,096 intervals.
  const totalCost = Number(BigInt(extraCellIntervals) * BigInt(prices.cell) +
    BigInt(splits) * BigInt(prices.split) + BigInt(merges) * BigInt(prices.merge));
  if (!Number.isSafeInteger(totalCost)) throw new RangeError("Layout cost exceeds safe integer range");
  return {
    totalCost, extraCellIntervals, splits, merges, peakCells, peakChanges, unencodableIntervals, steps,
    final: finalCut(frames, log.tail, active, steps.at(-1)!.cells),
  };
}

/**
 * Replay a sequence of minimum cuts. Each required cut is known at the start of
 * its interval. There is no forced retirement after the observation horizon.
 * Costs exclude encoding limits, deployment constraints and physical moves.
 * No cut is applied. The caller independently validates sources and rollout.
 */
export function reviewLayoutHistory(input: LayoutHistoryInput): LayoutHistoryReview {
  const { frames, snapshots, prices } = prepare(input);
  const ledgers = countGaps(frames, prices);
  const report = (log: Ledger) => summarize(log, frames, snapshots, prices);
  return freezeJson({
    appId: input.appId, domain: input.domain, start: input.start, end: input.end, intervalMs: input.intervalMs,
    prices, initialCells: 2 ** input.initial.depth + input.initial.splits.length,
    immediate: report(ledgers.immediate), growOnly: report(ledgers.growOnly),
    delayed: report(ledgers.delayed), hindsight: report(ledgers.hindsight),
  });
}
