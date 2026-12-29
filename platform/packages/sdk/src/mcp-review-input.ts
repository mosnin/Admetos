// Accept data properties without invoking accessors. The wire schema
// checks the detached copy and its final encoded size independently.
function invalid() {
  return new TypeError("Use plain JSON data and the exact review fields");
}

export function own(input: object, key: PropertyKey): unknown {
  const d = Object.getOwnPropertyDescriptor(input, key);
  if (!d?.enumerable || !("value" in d)) throw invalid();
  return d.value;
}

export function fields<T extends object>(input: T, keys: (keyof T)[]): T {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) throw invalid();
  const copy = Object.create(null);
  for (const k of Reflect.ownKeys(input)) {
    if (!keys.includes(k as keyof T)) throw invalid();
    copy[k] = own(input, k);
  }
  return copy;
}

export function dense(input: unknown[]): number {
  const n = Object.getOwnPropertyDescriptor(input, "length")?.value;
  if (Object.getPrototypeOf(input) !== Array.prototype || !Number.isSafeInteger(n) ||
      Reflect.ownKeys(input).length !== n + 1) throw invalid();
  return n;
}

// Snapshot data properties only. Charge a lower bound on JSON bytes
// before descending, including repeated subtrees. The shared wire schema
// applies the final encoded limit. No getters, toJSON, lossy numbers or holes.
export function json<T>(value: T, budget: number): T {
  let left = budget;
  function charge(cost: number) {
    if ((left -= cost) < 0) throw invalid();
  }
  function copy(v: unknown, depth: number): unknown {
    charge(1);
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0)) return v;
    if (typeof v === "string") { charge(v.length); return v; }
    if (typeof v !== "object" || depth >= 48) throw invalid();
    if (Array.isArray(v)) {
      const length = dense(v);
      if (length > left) throw invalid();
      return Array.from({ length }, (_, i) => copy(own(v, i), depth + 1));
    }
    if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw invalid();
    const out = Object.create(null);
    const keys = Reflect.ownKeys(v);
    if (keys.length > left) throw invalid();
    for (const key of keys) {
      if (typeof key !== "string") throw invalid();
      charge(key.length + 3);
      out[key] = copy(own(v, key), depth + 1);
    }
    return out;
  }
  return copy(value, 0) as T;
}

// Only bounded JSON from the SDK's checked responses and local plan.
// Keep the observed schema and comparison value together for review.
export function freezeReview<T>(report: T): T {
  const stack: unknown[] = [report];
  while (stack.length) {
    const value = stack.pop();
    if (value !== null && typeof value === "object") {
      Object.freeze(value);
      for (const child of Object.values(value)) stack.push(child);
    }
  }
  return report;
}
