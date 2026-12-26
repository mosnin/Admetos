import { z } from "zod";
import { OperationKey } from "./application.js";
import { CellLayout, CellPrefix, HOME_BITS, MAX_CELL_SPLITS } from "./geometry.js";
import { AppId, Slug } from "./ids.js";
import { Sha256Ref } from "./policy.js";

const size = 2 ** HOME_BITS;
const count = z.number().int().nonnegative();
const quantity = z.array(count).min(1).max(8);
const limit = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  capacity: z.number().int().positive(),
  expectedUnits: count,
});

/** Trusted, immutable input to one private capacity review. Times are UTC milliseconds, end exclusive. */
export const WorkloadWindow = z.strictObject({
  windowVersion: z.literal(1),
  appId: AppId,
  domain: Slug,
  snapshot: OperationKey,
  start: count,
  end: z.number().int().positive(),
  layout: CellLayout,
  expectedHomes: count.max(size),
  maxNewSplits: count.max(MAX_CELL_SPLITS),
  metrics: z.array(limit).min(1).max(8),
}).refine((w) => w.start < w.end && new Set(w.metrics.map((m) => m.name)).size === w.metrics.length,
  "Use one closed interval and distinct metric names")
  .refine((w) => {
    // No all-zero rows. Saturate at the home count so sums across different units cannot overflow.
    const available = w.metrics.reduce((n, m) => Math.min(size, n + Math.min(size, m.expectedUnits)), 0);
    return w.expectedHomes ? available >= w.expectedHomes : available === 0;
  }, "Impossible number of occupied homes");
export type WorkloadWindow = z.infer<typeof WorkloadWindow>;

/**
 * Report for exactly one prefix, including its empty homes. Counts and peaks
 * follow the window's metric order. A hash binds inputs and cannot authenticate
 * an observer. Use the SDK review for context-dependent checks.
 */
export const WorkloadReport = z.strictObject({
  reportVersion: z.literal(1),
  windowHash: Sha256Ref,
  prefix: CellPrefix,
  homes: count.max(size),
  units: quantity,
  peakBefore: quantity,
  peakAfter: quantity,
  overloadedHomes: count.max(size),
  examples: z.array(count.max(size - 1)).max(8),
  requiredSplits: count.max(size - 1),
  /** Null means the required refinement exceeds this window's change budget. */
  splits: z.array(CellPrefix).max(MAX_CELL_SPLITS).nullable(),
}).refine((r) => {
  const width = 2 ** (HOME_BITS - r.prefix.length);
  const first = r.prefix ? parseInt(r.prefix, 2) * width : 0;
  if (r.homes > width || r.overloadedHomes > r.homes || r.requiredSplits >= width ||
      r.examples.length !== Math.min(8, r.overloadedHomes) ||
      r.examples.some((n, i) => n < first || n >= first + width || (i > 0 && n <= r.examples[i-1]!))) return false;
  if (r.splits !== null) {
    if (r.splits.length !== r.requiredSplits) return false;
    for (const [i, p] of r.splits.entries()) {
      if (p.length >= HOME_BITS || !p.startsWith(r.prefix) || (i > 0 && p <= r.splits[i-1]!)) return false;
    }
  } else if (!r.requiredSplits) return false;
  if (r.peakBefore.length !== r.units.length || r.peakAfter.length !== r.units.length) return false;
  let available = 0;
  for (const [i, n] of r.units.entries()) {
    const before = r.peakBefore[i]!, after = r.peakAfter[i]!;
    if (before > n || after > before || (n > 0 && !after) || (!r.requiredSplits && before !== after)) return false;
    available = Math.min(size, available + Math.min(size, n));
  }
  return r.homes ? available >= r.homes : available === 0 && r.requiredSplits === 0;
}, "Inconsistent prefix, counts, peaks, examples or ordering");
export type WorkloadReport = z.infer<typeof WorkloadReport>;
