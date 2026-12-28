import { MCP_READ_LIST_LIMIT } from "./mcp-read-list.js";

export interface McpReadWaveLimits {
  /** Integer 1..3. Default one. */
  maxParallelGroups?: number;
  /** Total members of simultaneously started groups, 2..9. */
  maxInFlightReads?: number;
}

export interface McpReadSchedule {
  peakGroups: number;
  peakReads: number;
  /** Each index refers to a group in the original input. */
  waves: { groups: number[]; reads: number }[];
}

function invalid() {
  return new TypeError("Use groups of two or three reads and integer limits within the supported range");
}

function limit(input: McpReadWaveLimits, key: keyof McpReadWaveLimits, low: number, high: number, fallback: number) {
  const d = Object.getOwnPropertyDescriptor(input, key);
  if (!d) return fallback;
  if (!("value" in d) || !Number.isSafeInteger(d.value) || d.value < low || d.value > high) throw invalid();
  return d.value as number;
}

/** For a fixed partition of independent, freely reorderable reads, first
 * minimize waves, then simultaneous reads, then simultaneous groups.
 * Return undefined if even one group cannot fit. No group is divided. */
export function scheduleMcpReadGroups(widths: readonly number[], limits: McpReadWaveLimits = {}): McpReadSchedule | undefined {
  if (!Array.isArray(widths) || !widths.length || widths.length > MCP_READ_LIST_LIMIT / 2 ||
      Reflect.ownKeys(widths).length !== widths.length + 1 ||
      !limits || typeof limits !== "object" || Array.isArray(limits) ||
      (Object.getPrototypeOf(limits) !== Object.prototype && Object.getPrototypeOf(limits) !== null) ||
      Reflect.ownKeys(limits).some(k => k !== "maxParallelGroups" && k !== "maxInFlightReads")) throw invalid();
  const maxGroups = limit(limits, "maxParallelGroups", 1, 3, 1);
  const maxReads = limit(limits, "maxInFlightReads", 2, 9, maxGroups * 3);
  const pairs: number[] = [], triples: number[] = [];
  const n = widths.length;
  for (let i = 0; i < n; i++) {
    const d = Object.getOwnPropertyDescriptor(widths, i);
    if (!d || !("value" in d) || (d.value !== 2 && d.value !== 3)) throw invalid();
    (d.value === 2 ? pairs : triples).push(i);
  }
  const total = 2 * n + triples.length;
  if (total > MCP_READ_LIST_LIMIT) throw invalid();
  const largest = triples.length ? 3 : 2;
  if (largest > maxReads) return;
  const start = Math.max(Math.ceil(total / maxReads), Math.ceil(n / maxGroups));
  for (let count = start; count <= n; count++) {
    const short = Math.floor(n / count), longCount = n % count;
    const peakGroups = Math.ceil(n / count);
    const shortCount = count - longCount;
    const minimum = Math.max(largest, Math.ceil(total / count), 2 * peakGroups);
    for (let peakReads = minimum; peakReads <= maxReads; peakReads++) {
      // A wave of s groups can contain exactly 0..capacity(s) triples.
      // This is a concave function of s. Balancing group counts across
      // waves maximizes their combined capacity for every candidate cap.
      const capacity = (s: number) => Math.min(s, peakReads - 2 * s);
      if (shortCount * capacity(short) + longCount * capacity(short + 1) < triples.length) continue;
      const waves: McpReadSchedule["waves"] = [];
      if (count === n) {
        // In serial mode preserve the reviewed partition order exactly.
        let j = 0;
        for (let i = 0; i < n; i++) {
          const pair = pairs[j] === i;
          if (pair) j++;
          waves.push({ groups: [i], reads: pair ? 2 : 3 });
        }
      } else {
        // Assign triples to the last available slots and keep each size
        // class stable. Complete the smallest waves first.
        for (let i = count - 1; i >= 0; i--) {
          const size = short + Number(i >= shortCount);
          const extra = Math.min(triples.length, capacity(size));
          const groups = [
            ...pairs.splice(pairs.length - (size - extra), size - extra),
            ...triples.splice(triples.length - extra, extra),
          ].sort((a, b) => a - b);
          waves.push({ groups, reads: 2 * size + extra });
        }
        waves.reverse();
      }
      return { peakGroups, peakReads, waves };
    }
  }
  throw new Error("No serial schedule for validated groups");
}
