import { expect, it } from "vitest";
import { copyOrder } from "../src/range-copy.js";

// Price the actual pre-order split sequence and check every intermediate
// interval. Endpoints can have nonzero offsets in a larger directory.
function inspect(counts: number[]) {
  const leaves = counts.map(records => ({ records }));
  const pivots: number[] = [];
  const fixed = copyOrder([{ records: 0 }, ...leaves], 1, leaves.length + 1, pivots);
  let i = 0, height = 0;
  function visit(start: number, end: number, depth: number): bigint {
    if (end === start + 1) {
      height = Math.max(height, depth);
      return BigInt(counts[start - 1]!) * BigInt(depth);
    }
    const at = pivots[i++]!;
    if (!(start < at && at < end)) throw new Error("An intermediate interval would be empty");
    return visit(start, at, depth + 1) + visit(at, end, depth + 1);
  }
  const cost = visit(1, counts.length + 1, 0);
  if (i !== pivots.length || height !== Math.ceil(Math.log2(counts.length))) throw new Error("Wrong tree");
  return { cost, fixed };
}

// Independent of the aligned-block representation. Try every permissible
// root split in every subinterval, with explicit remaining height.
function optimum(counts: number[]) {
  const cache = new Map<string, bigint>();
  function price(a: number, b: number, depth: number): bigint {
    if (b - a === 1) return 0n;
    const key = [a, b, depth].join(",");
    const saved = cache.get(key);
    if (saved !== undefined) return saved;
    const capacity = 2 ** (depth - 1);
    let best = 1n << 62n;
    for (let j = Math.max(a + 1, b - capacity); j <= Math.min(a + capacity, b - 1); j++) {
      const trial = price(a, j, depth - 1) + price(j, b, depth - 1);
      if (trial < best) best = trial;
    }
    const result = best + counts.slice(a, b).reduce((s, x) => s + BigInt(x), 0n);
    cache.set(key, result);
    return result;
  }
  return price(0, counts.length, Math.ceil(Math.log2(counts.length)));
}

it("minimizes copies across 9,840 small ordered groups and wider asymmetric inputs", () => {
  let seen = 0;
  function verify(counts: number[]) {
    const { cost, fixed } = inspect(counts);
    if (fixed || cost !== optimum(counts)) throw new Error("Suboptimal order for " + counts.join(","));
    seen++;
  }
  function grow(xs: number[]) {
    if (xs.length) verify(xs);
    if (xs.length < 8) for (let v = 1; v <= 3; v++) grow([...xs, v]);
  }
  grow([]);
  expect(seen).toBe(9840);
  for (let n = 9; n <= 36; n++) {
    verify(Array.from({ length: n }, (_, i) => 1 + (n + i ** 3) % 103));
    // Near the precision limit a one-record difference can select a different optimum.
    const counts = Array(n).fill(1) as number[];
    counts[n - 1] = Number.MAX_SAFE_INTEGER - n;
    counts[n - 3] = 2;
    verify(counts);
  }
});

it("respects the original median-copy bound across the first and later imposed splits", () => {
  for (const n of [257, 511, 512, 513, 515, 767, 768, 769, 1023, 1025, 1234, 2099, 4081, 8193]) {
    const counts = Array.from({ length: n }, (_, i) => 1 + (i * 31 + n) % 79);
    const { cost, fixed } = inspect(counts);
    function median(start: number, end: number, depth = 0): number {
      if (end === start + 1) return counts[start]! * depth;
      const mid = (start + end) >>> 1;
      return median(start, mid, depth + 1) + median(mid, end, depth + 1);
    }
    expect(fixed === 0).toBe(2 ** Math.ceil(Math.log2(n)) - n <= 256);
    expect(cost <= BigInt(median(0, n))).toBe(true);
  }
});
