/**
 * Choose an ordered binary tree with the fewest copies at minimum height.
 * At height H, every leaf occupies an aligned block of 2^(H-depth) slots.
 * Lay out the leaves in order. A wider block saves one copy per record for
 * each doubling. Keep the greatest saving at every reachable slot offset.
 *
 * At most 256 extra slots per optimized subtree. With at most 65,536
 * positions the decision array is below 16 MiB. Larger gaps first retain
 * a median split, so neither height nor copies can exceed the median plan.
 * Return the number of these imposed, non-forced choices.
 */
export function copyOrder(loads: readonly { records: number }[], first: number, last: number, out: number[]): number {
  const n = last - first;
  if (n <= 1) return 0;
  const width = 1 << Math.ceil(Math.log2(n));
  const spare = width - n;
  if (!spare || spare > 256) {
    const mid = first + (n >>> 1);
    out.push(mid);
    return Number(spare > 0) + copyOrder(loads, first, mid, out) + copyOrder(loads, mid, last, out);
  }
  // Even 16 times MAX_SAFE_INTEGER fits a signed 64-bit slot.
  const stride = spare + 1;
  const depthSaved = new Uint8Array(n * stride);
  let best = new BigInt64Array(stride).fill(-1n), next = new BigInt64Array(stride);
  best[0] = 0n;
  for (let i = 0; i < n; i++) {
    next.fill(-1n);
    const weight = BigInt(loads[first + i]!.records);
    for (let used = 0; used <= spare; used++) {
      let score = best[used]!;
      if (score < 0n) continue;
      const start = i + used;
      for (let d = 0, span = 1; used + span <= stride && !(start & (span - 1)); d++, span *= 2) {
        const offset = used + span - 1;
        // On equal savings give the later leaf the smaller block.
        if (score >= next[offset]!) {
          next[offset] = score;
          depthSaved[i*stride + offset] = d;
        }
        score += weight;
      }
    }
    [best, next] = [next, best];
  }
  const starts = new Uint32Array(width);
  let j = spare;
  for (let i = n-1; i >= 0; i--) {
    j -= (1 << depthSaved[i*stride + j]!) - 1;
    starts[i+j] = first+i;
  }
  function visit(from: number, to: number, base: number, span: number) {
    if (to - from < 2) return;
    const half = span >>> 1;
    const mid = starts[base + half]!;
    if (mid <= from || mid >= to) throw new Error("Inconsistent copy order");
    out.push(mid);
    visit(from, mid, base, half);
    visit(mid, to, base + half, half);
  }
  visit(first, last, 0, width);
  return 0;
}
