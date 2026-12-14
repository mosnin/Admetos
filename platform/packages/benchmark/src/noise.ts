// The noise band (docs/benchmark.md, rule 3): a measure has fallen only when it lands outside the 95% bootstrap
// interval of the baseline runs, and does so again on a re-run. Deterministic: the resampling is seeded, so the same
// baseline always gives the same interval.

/** mulberry32: a small, well-mixed 32-bit generator. Seeded, so intervals are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const BASELINE_RUNS = 5;
export const RESAMPLES = 4000;

export interface Band {
  lo: number;
  hi: number;
  mean: number;
  n: number;
}

const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** Linear-interpolated quantile of a sorted array. */
function quantile(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * The 95% percentile-bootstrap interval of the mean of the baseline runs. One run (a deterministic check) gives a
 * zero-width band at its value.
 */
export function bootstrapBand(baseline: readonly number[], seed = 1, resamples = RESAMPLES): Band {
  if (baseline.length === 0) throw new RangeError("a band needs at least one baseline run");
  if (baseline.some((x) => !Number.isFinite(x))) throw new RangeError("baseline values are finite");
  const m = mean(baseline);
  if (baseline.length === 1) return { lo: m, hi: m, mean: m, n: 1 };
  const next = rng(seed);
  const means: number[] = new Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < baseline.length; i++) s += baseline[Math.floor(next() * baseline.length)]!;
    means[r] = s / baseline.length;
  }
  means.sort((a, b) => a - b);
  // A resampled mean can differ from the exact one in the last bits; the band always contains the baseline mean.
  return { lo: Math.min(m, quantile(means, 0.025)), hi: Math.max(m, quantile(means, 0.975)), mean: m, n: baseline.length };
}

/** Below the band. Scores are higher-is-better; a tiny epsilon keeps floating-point equality inside the band. */
export const below = (band: Band, value: number) => value < band.lo - 1e-9;
export const above = (band: Band, value: number) => value > band.hi + 1e-9;

export type Verdict = "holds" | "fell" | "rose" | "unconfirmed";

/**
 * The verdict for one measure: it fell only when the run and the confirming re-run are both below the band; a single
 * fall that the re-run does not repeat is "unconfirmed" and does not block. Pass the re-run only when the first run fell.
 */
export function verdict(band: Band, run: number, rerun?: number): Verdict {
  if (below(band, run)) {
    if (rerun === undefined) return "unconfirmed";
    return below(band, rerun) ? "fell" : "unconfirmed";
  }
  return above(band, run) ? "rose" : "holds";
}

/**
 * The probability that a harmless change is blocked, when each of `measures` independent measures has a chance
 * `alpha` of landing below its band by chance and a fall needs a confirming re-run. The spec's arithmetic: about forty
 * measures at 2.5% one-sided is above one half without the re-run, and under one in thirty with it.
 */
export function falseBlockRate(measures: number, alpha = 0.025, confirmed = true): number {
  const p = confirmed ? alpha * alpha : alpha;
  return 1 - (1 - p) ** measures;
}
