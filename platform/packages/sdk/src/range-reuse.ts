/** Reuse the same closed observation for several independent alternatives. */
import { indexedGrowth, type GrowthWindow, type GrowthReview } from "./range-growth.js";
import { checkCount, sampleCopy, type RangeSample } from "./range-map.js";
import { indexedPeak, loadIndex, type PeakReview, type WeightIndex, type WeightRun } from "./range-peak.js";

export interface RangeLoadIndex {
  readonly sample: RangeSample;
  /** Number of maximal runs of equal weights, across any source boundaries. */
  readonly runs: number;
  readonly largest: number;
  minimizePeak(requested: number): PeakReview;
  planGrowth(window: GrowthWindow): GrowthReview;
}

export function reuse(sample: RangeSample, index: WeightIndex): RangeLoadIndex {
  return Object.freeze<RangeLoadIndex>({
    sample, runs: index.runs, largest: index.largest,
    minimizePeak(requested) {
      checkCount(requested);
      return indexedPeak(sample, requested, index);
    },
    planGrowth(input) { return indexedGrowth(sample, input, () => index); },
  });
}

/**
 * Consume the ordered runs once and keep the cumulative index for later
 * questions. Drop this object to free it. Reviews bind without the index.
 */
export function indexRangeLoads(control: RangeSample, ordered: Iterable<WeightRun>): RangeLoadIndex {
  const sample = sampleCopy(control);
  return reuse(sample, loadIndex(sample, ordered));
}
