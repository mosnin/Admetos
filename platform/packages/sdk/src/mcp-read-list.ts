import {
  parseMcpReadList, planMcpReadChecks, type McpPreparedReads, type McpReadPlan, type McpReadPrincipal,
} from "@admetos/contracts";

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

export type GatewayReadListReport = {
  plan: McpReadPlan;
  /** Canonical list order even if the check groups have a different order. */
  reads: Observation[];
  checkedGroups: number;
} & (
  | { complete: true; prepared: McpPreparedReads[] }
  | { complete: false; prepared?: never }
);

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
      }
    }
    if (!matches || !checked.complete) return { complete: false, plan, reads, checkedGroups: prepared.length + 1 };
    prepared.push(checked);
  }
  return { complete: true, plan, reads, checkedGroups: prepared.length, prepared };
}
