// Production half of lib/tuning: what DialKit would return before anyone tunes anything, and no panel. Covers the
// control types the app declares (sliders, numbers, toggles, text, selects, springs, easings, actions, folders);
// test/tuning.test.ts proves it resolves every app config exactly as DialKit's own store does.
import type { DialConfig, ResolvedValues } from "dialkit";

type Tuple = [number, number, number, number?];
const isTuple = (v: unknown): v is Tuple => Array.isArray(v) && v.length >= 3 && v.length <= 4 && v.every((n) => typeof n === "number");
const typed = (v: unknown, type: string) => typeof v === "object" && v !== null && (v as { type?: unknown }).type === type;
const firstOption = (options: (string | { value: string })[]) => {
  const o = options[0];
  return o === undefined ? "" : typeof o === "string" ? o : o.value;
};

function leaf(v: unknown): { value: unknown } | null {
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") return { value: v };
  if (isTuple(v)) {
    const [seed, a, b] = v;
    const [min, max] = a > b ? [b, a] : a === b ? [a, a + 1] : [a, b];
    return { value: Math.max(min, Math.min(max, seed)) };
  }
  if (typed(v, "spring") || typed(v, "easing") || typed(v, "action")) return { value: structuredClone(v) };
  if (typed(v, "select") && Array.isArray((v as { options?: unknown }).options)) {
    const s = v as { default?: string; options: (string | { value: string })[] };
    return { value: s.default ?? firstOption(s.options) };
  }
  return null;
}

function resolve(config: DialConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(config)) {
    if (key === "_collapsed") continue;
    const l = leaf(v);
    if (l) out[key] = l.value;
    else if (typeof v === "object" && v !== null && !Array.isArray(v)) out[key] = resolve(v as DialConfig);
  }
  return out;
}

const cache = new WeakMap<object, unknown>();

/** A config's defaults, one stable object per config (so effects keyed on it run once). */
export function useDialKit<T extends DialConfig>(_name: string, config: T, _options?: unknown): ResolvedValues<T> {
  let values = cache.get(config);
  if (!values) cache.set(config, (values = resolve(config)));
  return values as ResolvedValues<T>;
}

export function TuningRoot(): null {
  return null;
}
