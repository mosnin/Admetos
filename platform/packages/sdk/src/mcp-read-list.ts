import {
  MCP_PREPARED_READ_VERSION, parseMcpReadList, planMcpReadChecks,
  type McpPreparedReads, type McpReadPlan, type McpReadPrincipal,
} from "@admetos/contracts";
import { snapshotReadNames } from "./mcp-reads.js";

export type GatewayReadList = {
  token: string;
  signal: AbortSignal;
  /** Independently expected kind of caller. The file cannot select the connection. */
  principal: McpReadPrincipal;
  /** Reviewed Accounts text. Never an authorization or a source of tool arguments. */
  list: string;
};

type Observation = {
  name: string;
  /** Zero-based index into the plan. */
  group: number;
  state: "matches" | "changed" | "unavailable" | "schema_omitted" | "not_checked";
};

/** Complete reports are immutable and private to this review. */
export type GatewayReadListReport = {
  plan: McpReadPlan;
  /** Canonical list order even if the check groups have a different order. */
  reads: Observation[];
  checkedGroups: number;
} & (
  | { complete: true; prepared: McpPreparedReads[] }
  | { complete: false; prepared?: never }
);

type Listed = Extract<McpPreparedReads["reads"][number], { state: "listed" }>;
const indexes = new WeakMap<GatewayReadListReport, Map<string, Listed>>();

// Only bounded JSON from the SDK's checked responses and local plan.
// Keep the observed schema and comparison value together for review.
export function freezeReadResult<T>(report: T): T {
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

/** Locally select 1–6 independent reads from one complete prepareReadList
 * result. Preserve caller order across check boundaries. The returned
 * copy carries the original guards. Execution still checks each one. */
export function selectPreparedReads(report: GatewayReadListReport, names: readonly string[]): McpPreparedReads {
  const index = indexes.get(report);
  if (!index) throw new TypeError("Use the original complete read-list report from this SDK instance");
  const reads = snapshotReadNames(names).map(name => {
    const row = index.get(name);
    if (!row) throw new TypeError("Select only names in this reviewed list");
    return row;
  });
  return { readCheck: MCP_PREPARED_READ_VERSION, complete: true, reads: structuredClone(reads) };
}

/** Strictly parse the entire proposal before the first await, including
 * OAuth refresh. No execution, retry, reordering of actions or authority
 * derived from the proposed scopes. A gap withholds all prepared groups. */
export async function inspectReadList({ list, principal, signal }: Omit<GatewayReadList, "token">,
  prepare: (names: string[]) => Promise<McpPreparedReads>): Promise<GatewayReadListReport> {
  signal.throwIfAborted();
  const parsed = parseMcpReadList(list);
  if (!parsed || principal !== parsed.principal) throw new TypeError("Invalid read list for this caller");
  const plan = planMcpReadChecks(parsed.rows.map(row => row.name));
  const expected = new Map(parsed.rows.map(row => [row.name, row.scopes]));
  const observations = new Map<string, Observation>();
  for (const [group, { reads }] of plan.groups.entries()) {
    for (const name of reads) observations.set(name, { name, group, state: "not_checked" });
  }
  const reads = parsed.rows.map(row => observations.get(row.name)!);
  const prepared: McpPreparedReads[] = [];
  const index = new Map<string, Listed>();
  const seen = new Set<string>();
  for (const names of plan.groups) {
    signal.throwIfAborted();
    const checked = await prepare(names.reads);
    signal.throwIfAborted();
    let matches = true;
    for (const row of checked.reads) {
      const slot = observations.get(row.name)!;
      if (row.state !== "listed") {
        slot.state = row.state;
        matches = false;
        continue;
      }
      if (seen.has(row.ifReadMatches)) throw new Error("Repeated conditional read value");
      seen.add(row.ifReadMatches);
      const scopes = expected.get(row.name)!;
      const required = row.details.requiredScopes;
      if (!row.details.principals?.includes(principal) || !required || required.length !== scopes.length ||
          ![...required].sort().every((s, i) => s === scopes[i])) {
        slot.state = "changed";
        matches = false;
      } else {
        slot.state = "matches";
        index.set(row.name, row);
      }
    }
    if (!matches || !checked.complete) return { complete: false, plan, reads, checkedGroups: prepared.length + 1 };
    prepared.push(checked);
  }
  const report = freezeReadResult({ complete: true as const, plan, reads, checkedGroups: prepared.length, prepared });
  indexes.set(report, index);
  return report;
}
