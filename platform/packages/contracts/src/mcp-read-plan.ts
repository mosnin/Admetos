import { MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT } from "./mcp-read-list.js";
import { canonicalMcpReadName, MCP_READ_CHECK_LIMIT } from "./mcp-read-check.js";

export interface McpReadPlan {
  /** Each group is a complete argument object for admetos_search. */
  groups: { reads: string[]; includeReadGuards: true }[];
  /** Sum of distinct apps per group, one listing per eligible app on cold caches. */
  productListings: number;
  /** Maximum separate components among plans with the minimum group count. */
  components: number;
}

// The construction and proof depend on a width of six. A protocol change
// must reconsider both. List size and app limits are independent of it.
const width: 6 = MCP_READ_CHECK_LIMIT;

/** Sharp worst case over all eligible lists with these counts. Logical
 * discovery work only. See ADR 0157 for the construction and witness. */
export function mcpReadPlanBudget(reads: number, apps: number) {
  if (!Number.isSafeInteger(reads) || !Number.isSafeInteger(apps) || apps < 1 || apps > reads ||
      apps > MCP_READ_LIST_APPS || reads > MCP_READ_LIST_LIMIT) throw new TypeError("Invalid read and app counts");
  return {
    requests: Math.ceil(reads / width),
    maxProductListings: apps + Math.floor((reads - apps) / width),
  };
}

/** Maximize the number of parts with sum zero modulo six. Pad the list
 * with fewer than six virtual reads. Every part then has a real app.
 * Linear after sorting. See ADR 0157 for the bounds attained in each case. */
function partition(sizes: number[]) {
  const total = sizes.reduce((a, b) => a + b, 0);
  const pad = (width - total % width) % width;
  const zero: number[] = [], three: number[] = [];
  let one: number[] = Array(pad).fill(-1), two: number[] = [], four: number[] = [], five: number[] = [];
  const buckets = [zero, one, two, three, four, five];
  for (let i = sizes.length - 1; i >= 0; i--) buckets[sizes[i]! % width]!.push(i);
  const parts: number[][] = [];
  function take(...from: number[][]) {
    const part = [];
    for (const bucket of from) {
      const i = bucket.pop();
      if (i === undefined) throw new Error("Invalid read partition");
      if (i !== -1) part.push(i);
    }
    if (!part.length) throw new Error("Empty read partition");
    parts.push(part.sort((a, b) => a - b));
  }

  // A singleton or complementary pair can always be isolated without loss.
  while (zero.length) take(zero);
  while (one.length && five.length) take(one, five);
  while (two.length && four.length) take(two, four);
  while (three.length >= 2) take(three, three);

  // Negating every residue preserves zero sums. This leaves ones, either
  // twos or fours, and at most one three.
  if (five.length) {
    [one, five] = [five, one];
    [two, four] = [four, two];
  }
  if (three.length) {
    if (two.length) take(three, one, two);
    else if (one.length >= 3) take(three, one, one, one);
    else take(three, one, four, four);
  }
  // Fours use pairs of ones first. Twos can always make exact sixes.
  while (four.length && one.length) take(four, one, one);
  while (four.length) take(four, four, four);
  while (two.length >= 3) take(two, two, two);
  if (two.length === 2) take(two, two, one, one);
  if (two.length === 1) take(two, one, one, one, one);
  while (one.length) take(one, one, one, one, one, one);
  return parts.sort((a, b) => a[0]! - b[0]!);
}

/** Plan inspections without credentials, tool arguments or I/O.
 * Canonical order is independent of locale and selection order. */
export function planMcpReadChecks(names: readonly string[]): McpReadPlan {
  const invalid = () => new TypeError(`Supply 1–${MCP_READ_LIST_LIMIT} distinct canonical read names from up to ${MCP_READ_LIST_APPS} apps`);
  const length = Array.isArray(names) ? names.length : 0;
  if (!Number.isSafeInteger(length) || length < 1 || length > MCP_READ_LIST_LIMIT) throw invalid();
  // Keep the immutable input strings. Reconstructing canonical names
  // from slices retains an extra copy of every name in a long-lived plan.
  const seen = new Set<string>();
  const targets = new Map<string, string[]>();
  for (let i = 0; i < length; i++) {
    const name = names[i];
    if (typeof name !== "string" || seen.has(name)) throw invalid();
    const parts = canonicalMcpReadName(name);
    if (!parts) throw invalid();
    seen.add(name);
    const group = targets.get(parts.appId);
    if (group) group.push(name);
    else targets.set(parts.appId, [name]);
    if (targets.size > MCP_READ_LIST_APPS) throw invalid();
  }
  const byApp = [...targets.keys()].sort().map(app => targets.get(app)!.sort());
  const parts = partition(byApp.map(app => app.length));
  const groups: McpReadPlan["groups"] = [];
  for (const part of parts) {
    const block = part.flatMap(i => byApp[i]!);
    for (let i = 0; i < block.length; i += width) {
      groups.push({ reads: block.slice(i, i + width), includeReadGuards: true });
    }
  }
  return { groups, productListings: targets.size + groups.length - parts.length, components: parts.length };
}
