import { MCP_READ_GROUP_LIMIT } from "./mcp-read-group.js";
import { MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT } from "./mcp-read-list.js";
import { canonicalReadSet } from "./mcp-read-set.js";

/** Counts for independent small reads on one connection. They describe
 * logical work when every request is fully eligible and dispatched. */
export interface McpReadGroupPlan {
  requests: number;
  productListings: number;
  /** Requests containing more than one product. */
  mixedGroups: number;
  /** Each entry contains only names, with no authority or arguments. */
  groups: { names: string[] }[];
}

export interface McpReadGroupLimits {
  maxRequests?: number;
  maxProductListings?: number;
  maxMixedGroups?: number;
}

const width: 3 = MCP_READ_GROUP_LIMIT;
const keys = new Set(["maxRequests", "maxProductListings", "maxMixedGroups"]);
function budgets(input: McpReadGroupLimits) {
  const invalid = () => new TypeError("Use nonnegative integer limits for requests, product listings and mixed groups");
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      (Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null)) throw invalid();
  const out = {
    maxRequests: Number.MAX_SAFE_INTEGER,
    maxProductListings: Number.MAX_SAFE_INTEGER,
    maxMixedGroups: Number.MAX_SAFE_INTEGER,
  };
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== "string" || !keys.has(key)) throw invalid();
    const entry = Object.getOwnPropertyDescriptor(input, key);
    if (!entry || !("value" in entry) || !Number.isSafeInteger(entry.value) || entry.value < 0) throw invalid();
    out[key as keyof McpReadGroupLimits] = entry.value;
  }
  return out;
}

/** Sharp worst case for the fewest possible requests with no other
 * constraints. In particular the bound assumes mixed groups are allowed. */
export function mcpReadGroupBudget(reads: number, apps: number) {
  if (!Number.isSafeInteger(reads) || !Number.isSafeInteger(apps) || apps < 1 || apps > reads ||
      apps > MCP_READ_LIST_APPS || reads < 2 || reads > MCP_READ_LIST_LIMIT) throw new TypeError("Invalid read and app counts");
  // A single read alongside one full multiple of three forces a split.
  const extra = Number(apps === 2 && reads % width === 1);
  return { requests: Math.ceil(reads / width), maxProductListings: apps + Math.floor((reads - apps) / width) + extra };
}

export type McpReadGroupCost = Omit<McpReadGroupPlan, "groups">;

// Lowest possible cost per request count until the minimum amount of
// mixing is attained. Both bounds hold simultaneously. See ADR 0165.
function frontier(sizes: readonly number[], limits: Required<McpReadGroupLimits>) {
  const bad = () => new TypeError("Supply positive integer read counts for up to 12 products, totaling 2–64");
  if (!Array.isArray(sizes) || sizes.length > MCP_READ_LIST_APPS) throw bad();
  let total = 0, full = 0, ones = 0, twos = 0, units = 0;
  const length = sizes.length;
  for (let i = 0; i < length; i++) {
    const n = sizes[i]!;
    if (!Number.isSafeInteger(n) || n < 1 || n > MCP_READ_LIST_LIMIT) throw bad();
    total += n;
    full += Math.floor(n / width);
    if (n % width === 1) ones++;
    if (n % width === 2) twos++;
    if (n === 1) units++;
  }
  if (total < 2 || total > MCP_READ_LIST_LIMIT) throw bad();
  const minimumMixed = Math.ceil(units / width);
  const split = units === 1 && ones === 1 && twos === 0;
  const minimumListings = full + ones + twos + Number(split);
  const costs: McpReadGroupCost[] = [];
  const max = Math.min(limits.maxRequests, Math.floor(total / 2));
  for (let requests = Math.ceil(total / width); requests <= max; requests++) {
    const pairs = width * requests - total;
    const productListings = Math.max(minimumListings, total - requests - full);
    const bonus = Math.min(pairs, Math.floor((pairs + twos) / 2));
    const mixedGroups = Math.max(minimumMixed, requests - full - bonus);
    const previous = costs.at(-1);
    if (productListings <= limits.maxProductListings && mixedGroups <= limits.maxMixedGroups &&
        (!previous || productListings < previous.productListings || mixedGroups < previous.mixedGroups)) {
      costs.push({ requests, productListings, mixedGroups });
    }
    if (mixedGroups === minimumMixed) break;
  }
  return { costs, total, twos, split };
}

/** Cost choices using only per-product counts. No product IDs, names,
 * grants or arguments required. The counts cannot prove eligibility. */
export function mcpReadGroupCosts(sizes: readonly number[], limits: McpReadGroupLimits = {}): McpReadGroupCost[] {
  return frontier(sizes, budgets(limits)).costs;
}

function assign(byApp: string[][], pairs: number, twos: number, split: boolean) {
  const groups: McpReadGroupPlan["groups"] = [];
  const singles: string[] = [], doubles: string[][] = [];
  // A two-name remainder already fits a pure pair. Each additional
  // two pairs can consume a triple plus one from the very same app.
  let convert = Math.floor((pairs - twos) / 2);
  for (const names of byApp) {
    let i = 0;
    if (convert > 0 && names.length >= 4 && names.length % width === 1) {
      groups.push({ names: names.slice(0, 2) }, { names: names.slice(2, 4) });
      convert--;
      pairs -= 2;
      i = 4;
    } else if (split && names.length >= 3) {
      // A lone unit app alongside multiples of three needs a partner.
      doubles.push(names.slice(0, 2));
      singles.push(names[2]!);
      split = false;
      i = 3;
    }
    for (; i + width <= names.length; i += width) groups.push({ names: names.slice(i, i + width) });
    if (names.length - i === 2) doubles.push(names.slice(i));
    else if (names.length - i === 1) singles.push(names[i]!);
  }
  while (pairs > 0) {
    groups.push({ names: doubles.pop() ?? [singles.pop()!, singles.pop()!] });
    pairs--;
  }
  while (doubles.length && singles.length) groups.push({ names: [...doubles.pop()!, singles.pop()!] });
  while (singles.length) groups.push({ names: [singles.pop()!, singles.pop()!, singles.pop()!] });
  while (doubles.length) {
    const [a, b] = doubles.pop()!;
    groups.push({ names: [...doubles.pop()!, a!] }, { names: [...doubles.pop()!, b!] });
  }
  return groups;
}

/** Every nondominated cost triple, one deterministic partition per
 * triple. Empty means the limits cannot be met. Never execute these
 * automatically. Use only for independently approved, freely reorderable
 * reads with the same provenance, each eligible for admetos_read_group. */
export function planMcpReadGroups(names: readonly string[], limits: McpReadGroupLimits = {}): McpReadGroupPlan[] {
  const caps = budgets(limits);
  const byApp = canonicalReadSet(names, 2);
  const { total, twos, split, costs } = frontier(byApp.map(app => app.length), caps);
  return costs.map(cost => ({ ...cost, groups: assign(byApp, width * cost.requests - total, twos, split) }));
}
