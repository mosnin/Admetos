import { canonicalMcpReadName } from "./mcp-read-check.js";
import { MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT } from "./mcp-read-list.js";

/** Snapshot and validate the entire set, sorted by app then name. */
export function canonicalReadSet(names: readonly string[], minimum: 1 | 2): string[][] {
  const invalid = () => new TypeError(`Supply ${minimum}–${MCP_READ_LIST_LIMIT} distinct canonical read names from up to ${MCP_READ_LIST_APPS} apps`);
  const length = Array.isArray(names) ? names.length : 0;
  if (!Number.isSafeInteger(length) || length < minimum || length > MCP_READ_LIST_LIMIT) throw invalid();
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
  return [...targets.keys()].sort().map(app => targets.get(app)!.sort());
}
