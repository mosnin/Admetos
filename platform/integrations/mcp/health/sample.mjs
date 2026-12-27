// Fixed-sample, lower-tail binomial test for a predeclared failure ceiling.
// Keep the probability comparison integral. See ADR 0148 for assumptions.
export const maxTrials = 1_000_000;
const M = 1_000_000n;
const limit = Number(M);
const ceil = (a, b) => (a + b - 1n) / b;
const within = (x, min, max) => Number.isInteger(x) && min <= x && x <= max;

// Bound (q / M)^e from both sides, rounding outwards at every operation.
// Every intermediate lies in [0, scale]. The number of multiplications
// grows as log(e). This also handles underflow without rounding to zero
// on the upper side.
function power(q, e, scale) {
  let a = q * scale / M, b = ceil(q * scale, M);
  let low = scale, high = scale;
  while (e > 0) {
    if (e % 2) {
      low = low * a / scale;
      high = ceil(high * b, scale);
    }
    e = Math.floor(e / 2);
    if (e) {
      a = a * a / scale;
      b = ceil(b * b, scale);
    }
  }
  return [low, high];
}

// P(X <= k) = (q/M)^(n-k) * sum(C(n,i) p^i q^(k-i)) / M^k.
// p and q are integer parts per million. Test the exact rational
// threshold riskPpm / (M * comparisons), including at equality.
function fits(n, p, k, riskPpm, comparisons) {
  if (n <= k) return false;
  const q = M - p;
  let sum = 1n, term = 1n;
  for (let i = 1; i <= k; i++) {
    term = term * BigInt(n - i + 1) * p / BigInt(i);
    sum = sum * q + term;
  }
  const left = sum * M * BigInt(comparisons);
  const right = M ** BigInt(k) * BigInt(riskPpm);
  const exponent = n - k;
  const scale = 1n << BigInt(left.toString(2).length + 128);
  const [low, high] = power(q, exponent, scale);
  if (left * high <= right * scale) return true;
  if (left * low > right * scale) return false;
  // Exact tie or an unresolved interval. Bound the work even for a
  // specially chosen input. Never round a borderline plan into a pass.
  if (n > 4096) return null;
  return left * q ** BigInt(exponent) <= right * M ** BigInt(exponent);
}

/** Smallest trial count with a certified passing tail and a failing
 * predecessor. The admissible count of bad outcomes is fixed in advance.
 * If a comparison is unresolved, return no plan. */
export function minimumTrials(ceilingPpm, maxBad, riskPpm, comparisons) {
  if (!within(ceilingPpm, 1, limit - 1) || !within(maxBad, 0, 64) ||
      !within(riskPpm, 1, 100_000) || !within(comparisons, 1, 5)) {
    throw Error("Invalid fixed sample");
  }
  const check = n => fits(n, BigInt(ceilingPpm), maxBad, riskPpm, comparisons);
  let low = maxBad, high = maxTrials;
  const last = check(high);
  const uncertain = { minimumTrials: null, issue: "precision" };
  if (last === null) return uncertain;
  if (!last) return { minimumTrials: null, issue: "record_limit" };
  // The tail cannot increase when a trial is appended. Invariant:
  // low fails and high passes. Both bounds were checked at exit.
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    const ok = check(mid);
    if (ok === null) return uncertain;
    if (ok) high = mid;
    else low = mid;
  }
  return { minimumTrials: high };
}
