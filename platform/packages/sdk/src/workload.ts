import { WorkloadReport, WorkloadWindow, argumentsHash } from "@admetos/contracts";
import { HOME_BITS, cellPrefix, type PlacementLayout } from "@admetos/contracts/placement";
import { freezeJson } from "./definition.js";
import type { Geometry } from "./geometry.js";
import { refinement } from "./refinement.js";

export { WorkloadReport, WorkloadWindow };

/** One authority supplies the same closed, complete snapshot description to every observer. */
export interface WorkloadOptions extends Omit<WorkloadWindow, "layout" | "metrics"> {
  readonly layout: PlacementLayout;
  readonly metrics: readonly WorkloadWindow["metrics"][number][];
}

export interface WorkloadStats {
  readonly homes: number;
  readonly requiredSplits: number;
  readonly overloadedHomes: number;
  readonly examples: readonly number[];
  readonly metrics: readonly {
    readonly name: string;
    readonly capacity: number;
    readonly units: number;
    readonly peakBefore: number;
    /** Peak on the joint refinement, including the benefit of every other resource's splits. */
    readonly peakAfter: number;
  }[];
}

export type WorkloadPlan =
  | { kind: "hold"; reason: "incomplete"; homes: number; units: readonly number[] }
  | { kind: "hold"; reason: "overloaded_home" | "change_limit" | "layout_limit"; stats: WorkloadStats }
  | { kind: "fits"; stats: WorkloadStats }
  | { kind: "review"; expectedRevision: number; proposed: Geometry; stats: WorkloadStats };

export interface WorkloadSurvey {
  readonly windowHash: string;
  /** One occupied row per home, in numeric order. An empty partition still emits a report. */
  partition(prefix?: string): {
    add(home: number, units: ArrayLike<number>): void;
    finish(): WorkloadReport;
  };
  /** Fold two complete ordered sibling reports into a report their parent can use. */
  combine(left: WorkloadReport, right: WorkloadReport): WorkloadReport;
  /** Stream an ordered cover of the entire address space. Errors close the collector. */
  collect(): {
    add(report: WorkloadReport): void;
    finish(): WorkloadPlan;
  };
  /** Convenience for an in-memory or synchronously streamed cover. */
  review(reports: Iterable<WorkloadReport>): WorkloadPlan;
}

const space = 2 ** HOME_BITS;
const code = (prefix: string) => parseInt("1" + prefix, 2);
const width = (prefix: string) => 2 ** (HOME_BITS - prefix.length);
const first = (prefix: string) => prefix ? parseInt(prefix, 2) * width(prefix) : 0;
const sum = (a: number, b: number) => {
  if (!Number.isSafeInteger(a + b)) throw new RangeError("Workload total exceeds safe integer range");
  return a + b;
};

function lowerBound(items: readonly string[], key: string) {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid]! < key) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Review a private, complete measurement. Reports must come from trusted
 * observers over a shared, immutable snapshot. The window hash binds the
 * question. It does not authenticate a report or prove its contents.
 * This planner never installs a layout or grants capacity.
 */
export async function workloadSurvey(options: WorkloadOptions): Promise<WorkloadSurvey> {
  const window = WorkloadWindow.parse(options);
  window.layout.splits.sort();
  const { metrics, expectedHomes, maxNewSplits, layout } = window;
  const { depth, revision, splits } = layout;
  const existing = new Set(splits.map(code));
  const internal = (p: string) => p.length < depth || existing.has(code(p));
  const windowHash = await argumentsHash({ protocol: "admetos.workload.window.v1", window });
  const dimensions = metrics.length;
  const caps = metrics.map((m) => m.capacity);
  const over = (values: number[]) => values.some((v, i) => v > caps[i]!);

  function partition(prefix = "") {
    if (!cellPrefix(prefix)) throw new TypeError("Expected a binary range");
    const start = first(prefix), end = start + width(prefix);
    const added: string[] = [], examples: number[] = [];
    // At most one open prefix at each depth. Empty subtrees have zero load.
    const totals = new Float64Array((HOME_BITS + 1) * dimensions);
    const before = new Float64Array(totals.length);
    const after = new Float64Array(totals.length);
    let previous = -1, homes = 0, requiredSplits = 0, overloadedHomes = 0, closed = false;
    const root = prefix.length * dimensions;

    function close(level: number) {
      const at = level * dimensions, parent = at - dimensions;
      const id = (1 << level) + (previous >>> (HOME_BITS - level));
      const divided = level < depth || existing.has(id);
      let split = false;
      if (!divided && level < HOME_BITS) {
        for (let i = 0; i < dimensions; i++) {
          if (totals[at+i]! > caps[i]!) {
            split = true;
            break;
          }
        }
        if (split && ++requiredSplits <= maxNewSplits) added.push(id.toString(2).slice(1));
      }
      for (let i = 0; i < dimensions; i++) {
        const k = at+i, p = parent+i;
        const n = totals[k]!;
        const oldPeak = divided ? before[k]! : n;
        const newPeak = divided || split ? after[k]! : n;
        if (at === root) {
          before[k] = oldPeak;
          after[k] = newPeak;
        } else {
          totals[p] = sum(totals[p]!, n);
          before[p] = Math.max(before[p]!, oldPeak);
          after[p] = Math.max(after[p]!, newPeak);
          totals[k] = before[k] = after[k] = 0;
        }
      }
    }

    function add(home: number, units: ArrayLike<number>) {
      if (closed) throw new Error("Workload partition is closed");
      closed = true; // A failed read or fold cannot become a complete observation.
      if (!Number.isSafeInteger(home) || home < start || home >= end || home <= previous ||
          units?.length !== dimensions) throw new RangeError("Expected sorted distinct homes in range and one value per metric");
      if (previous >= 0) {
        const common = Math.clz32(previous ^ home) - (32 - HOME_BITS);
        for (let level = HOME_BITS; level > common; level--) close(level);
      }
      let active = false, hot = false;
      for (let i = 0; i < dimensions; i++) {
        const n = units[i]!;
        if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Expected nonnegative safe quantities");
        if (n) active = true;
        if (n > caps[i]!) hot = true;
        totals[HOME_BITS * dimensions + i] = n;
      }
      if (!active) throw new RangeError("Omit unoccupied homes");
      if (hot && ++overloadedHomes <= 8) examples.push(home);
      homes++;
      previous = home;
      closed = false;
    }

    function finish(): WorkloadReport {
      if (closed) throw new Error("Workload partition is closed");
      closed = true;
      if (previous >= 0) for (let i = HOME_BITS; i >= prefix.length; i--) close(i);
      const take = (v: Float64Array) => Array.from(v.subarray(root, root + dimensions));
      return freezeJson({
        reportVersion: 1 as const, windowHash, prefix, homes, units: take(totals),
        peakBefore: take(before), peakAfter: take(after), requiredSplits, overloadedHomes, examples,
        splits: requiredSplits > maxNewSplits ? null : added.sort(),
      });
    }

    return { add, finish };
  }

  // Totals detect a lost tail. A complete, ordered prefix cover also detects a
  // repeated interval masking a different interval with exactly the same totals.
  function accept(input: WorkloadReport) {
    const r = WorkloadReport.parse(input);
    const p = r.prefix, w = width(p);
    const leaves = 2 ** Math.max(0, depth - p.length) +
      lowerBound(splits, p + "2") - lowerBound(splits, p);
    const changed = r.requiredSplits > 0;
    if (r.windowHash !== windowHash || r.units.length !== dimensions ||
        (r.splits === null) !== (r.requiredSplits > maxNewSplits) || r.requiredSplits + leaves > w ||
        (r.overloadedHomes > 0) !== over(r.peakAfter) ||
        (changed && !over(r.peakBefore)) || (!changed && !r.overloadedHomes && over(r.peakBefore)) ||
        (!internal(p) && w > 1 && over(r.units) !== changed)) {
      throw new TypeError("Inconsistent workload window or refinement");
    }
    for (let i = 0; i < dimensions; i++) {
      const n = r.units[i]!;
      const minPeak = (count: number) => Math.ceil(n / Math.max(1, Math.min(count, r.homes)));
      if (r.peakBefore[i]! < minPeak(leaves) || r.peakAfter[i]! < minPeak(leaves + r.requiredSplits)) {
        throw new TypeError("Reported peak is too small");
      }
    }
    const seen = new Set<string>();
    for (const split of r.splits ?? []) {
      const parent = split.slice(0, -1);
      if (internal(split) || (split !== p && !internal(parent) && !seen.has(parent))) {
        throw new TypeError("Expected a complete refinement of this range");
      }
      seen.add(split);
    }
    return r;
  }

  function join(left: WorkloadReport, right: WorkloadReport): WorkloadReport {
    const prefix = left.prefix.slice(0, -1);
    if (prefix + "0" !== left.prefix || prefix + "1" !== right.prefix) {
      throw new RangeError("Expected two ordered sibling ranges");
    }
    const units = left.units.map((n, i) => sum(n, right.units[i]!));
    const divided = internal(prefix), split = !divided && over(units);
    const requiredSplits = left.requiredSplits + right.requiredSplits + Number(split);
    // Nonnegative quantities imply that if the parent fits, no descendant
    // exceeds any limit. Otherwise every valid refinement must split it.
    const peak = (a: number[], b: number[]) => a.map((n, i) => Math.max(n, b[i]!));
    return {
      reportVersion: 1, windowHash, prefix, homes: left.homes + right.homes, units,
      peakBefore: divided ? peak(left.peakBefore, right.peakBefore) : [...units],
      peakAfter: divided || split ? peak(left.peakAfter, right.peakAfter) : [...units],
      overloadedHomes: left.overloadedHomes + right.overloadedHomes,
      examples: [...left.examples, ...right.examples].slice(0, 8),
      requiredSplits, splits: requiredSplits > maxNewSplits ? null :
        [...(split ? [prefix] : []), ...left.splits!, ...right.splits!],
    };
  }

  function collect() {
    let next = 0, closed = false, homes = 0;
    const units = metrics.map(() => 0);
    const stack: WorkloadReport[] = [];
    function add(input: WorkloadReport) {
      if (closed) throw new Error("Workload collector is closed");
      closed = true;
      let r = accept(input);
      if (first(r.prefix) !== next) throw new RangeError("Expected a contiguous prefix cover in address order");
      next += width(r.prefix);
      homes += r.homes;
      for (let i = 0; i < dimensions; i++) units[i] = sum(units[i]!, r.units[i]!);
      while (stack.length && stack[stack.length - 1]!.prefix.length === r.prefix.length) {
        r = join(stack.pop()!, r);
      }
      stack.push(r);
      closed = false;
    }
    function finish(): WorkloadPlan {
      if (closed) throw new Error("Workload collector is closed");
      closed = true;
      if (next !== space || homes !== expectedHomes || metrics.some((m, i) => m.expectedUnits !== units[i])) {
        return { kind: "hold", reason: "incomplete", homes, units: Object.freeze(units) };
      }
      const report = stack[0]!;
      if (stack.length !== 1 || report.prefix !== "") throw new Error("Incomplete reduction");
      const { requiredSplits, overloadedHomes, examples } = report;
      const stats = freezeJson({
        homes, requiredSplits, overloadedHomes, examples,
        metrics: metrics.map(({ name, capacity }, i) => ({
          name, capacity, units: units[i]!, peakBefore: report.peakBefore[i]!, peakAfter: report.peakAfter[i]!,
        })),
      });
      if (overloadedHomes) return { kind: "hold", reason: "overloaded_home", stats };
      if (requiredSplits > maxNewSplits) return { kind: "hold", reason: "change_limit", stats };
      if (requiredSplits === 0) return { kind: "fits", stats };
      const proposed = refinement(layout, report.splits!);
      if (!proposed) return { kind: "hold", reason: "layout_limit", stats };
      return { kind: "review", expectedRevision: revision, proposed, stats };
    }
    return { add, finish };
  }

  return Object.freeze<WorkloadSurvey>({
    windowHash, partition, collect,
    combine: (left, right) => freezeJson(join(accept(left), accept(right))),
    review(reports) {
      const collector = collect();
      for (const report of reports) collector.add(report);
      return collector.finish();
    },
  });
}
