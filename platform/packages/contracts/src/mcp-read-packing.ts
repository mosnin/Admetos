import type { McpReadGroupCost, McpReadGroupPlan } from "./mcp-read-group-plan.js";
import { MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT } from "./mcp-read-list.js";

// Internal witnesses for every efficient (listings, mixing) pair at
// EACH request count. More requests can improve wave count. See ADR 0178.
export interface Packing extends McpReadGroupCost {
  /** Number of triples made up of a single app. */
  pure: number;
}

function invalid() {
  return new TypeError("Use positive integer app sizes for 2–64 reads from at most 12 products");
}

export function readPackings(input: readonly number[]) {
  if (!Array.isArray(input) || input.length > MCP_READ_LIST_APPS || Reflect.ownKeys(input).length !== input.length + 1) {
    throw invalid();
  }
  const length = input.length;
  let total = 0, full = 0, units = 0, first = 0, even = 0;
  for (let i = 0; i < length; i++) {
    const d = Object.getOwnPropertyDescriptor(input, i);
    if (!d?.enumerable || !("value" in d) || !Number.isSafeInteger(d.value) || d.value < 1 || d.value > MCP_READ_LIST_LIMIT) {
      throw invalid();
    }
    const n = d.value as number;
    total += n;
    const f = Math.floor(n / 3);
    full += f;
    if (n === 1) units++;
    else {
      first += n % 2;
      even += f - Number(n % 3 === 1);
    }
  }
  if (total < 2 || total > MCP_READ_LIST_LIMIT) throw invalid();
  const options: Packing[] = [];
  for (let requests = Math.ceil(total / 3); 2 * requests <= total; requests++) {
    const triples = total - 2 * requests, pairs = requests - triples;
    // Fewer pure triples cannot lower the listing bound. Keep strictly
    // improving mixing costs and replace ties at equal listing cost.
    for (let pure = Math.min(full, triples); pure >= 0; pure--) {
      const odd = units + (pure < first ? first - pure : pure > even ? pure - even : (pure - first) % 2);
      const doubles = Math.min(requests - pure, (total - 3 * pure - odd) / 2);
      const productListings = total - 2 * pure - doubles;
      const mixedGroups = requests - pure - Math.min(pairs, doubles);
      const previous = options.at(-1);
      if (previous?.requests === requests) {
        if (mixedGroups >= previous.mixedGroups) continue;
        if (productListings === previous.productListings) options.pop();
      }
      options.push({ requests, productListings, mixedGroups, pure });
    }
  }
  return { total, options };
}

/** Choose whole triples to minimize the number of odd leftovers. The
 * listed costs are efficient at this request count, so arbitrary filling
 * of remaining slots cannot improve on either bound. */
export function assignPacking(byApp: string[][], total: number, plan: Packing) {
  const { requests, pure, productListings } = plan;
  const take = byApp.map(() => 0);
  let left = pure;
  // Eliminate one odd leftover per eligible app, then take triples
  // two at a time. At most one of the pairs of triples is partial.
  for (const [i, { length }] of byApp.entries()) {
    if (left && length >= 3 && length % 2) { take[i] = 1; left--; }
  }
  for (const [i, { length }] of byApp.entries()) {
    const room = Math.floor((length - 3 * take[i]!) / 6) * 2;
    const more = Math.min(left, room);
    take[i]! += more;
    left -= more;
  }
  // Beyond the even range, each remaining triple creates one odd app.
  for (const [i, { length }] of byApp.entries()) {
    if (left && length - 3 * take[i]! >= 3) { take[i]!++; left--; }
  }
  const groups: McpReadGroupPlan["groups"] = [];
  let pairs = 3 * requests - total;
  let doubles = total - 2 * pure - productListings;
  const singles: string[] = [], partial: string[][] = [];
  for (const [i, names] of byApp.entries()) {
    let at = 0;
    for (let j = 0; j < take[i]!; j++, at += 3) groups.push({ names: names.slice(at, at + 3) });
    for (; doubles && at + 2 <= names.length; doubles--, at += 2) {
      const pair = names.slice(at, at + 2);
      if (pairs) { groups.push({ names: pair }); pairs--; }
      else partial.push(pair);
    }
    singles.push(...names.slice(at));
  }
  for (const pair of partial) groups.push({ names: [...pair, singles.pop()!] });
  while (pairs > 0) { groups.push({ names: [singles.pop()!, singles.pop()!] }); pairs--; }
  while (singles.length) groups.push({ names: [singles.pop()!, singles.pop()!, singles.pop()!] });
  return groups;
}
