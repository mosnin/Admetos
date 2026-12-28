import {
  McpReadWorkflow, mcpDigest, mcpReadProjection, type McpReadCheck, type McpPreparedReads, type McpSearchDetails,
} from "@admetos/contracts";
import { record } from "./mcp-wire.js";

export type GatewayWorkflow = {
  token: string;
  signal: AbortSignal;
  /** From trusted host configuration, never from the candidate or an agent. */
  approved: { server: string; reviewId: string };
  workflow: unknown;
};
type Observation =
  | { name: string; state: "unavailable" | "schema_omitted" | "changed" }
  | { name: string; state: "matches" | "review_input"; details: McpSearchDetails };

export type GatewayWorkflowCheck = {
  id: string;
  reviewId: string;
  /** Compares discovery metadata only. No state authorizes a read. */
  state: "matches" | "review_input" | "blocked";
  reads: Observation[];
  /** Returned only by prepareWorkflow when every step is available.
   * Provider input still needs review. No automatic execution. */
  prepared?: McpPreparedReads;
};

/** Capture the host pin and a deep, strictly parsed copy before any I/O,
 * including OAuth refresh. Only the ordered read names leave this client. */
export async function verifyWorkflow(url: string, { signal, approved, workflow }: Omit<GatewayWorkflow, "token">,
  check: (names: string[]) => Promise<McpReadCheck | McpPreparedReads>): Promise<GatewayWorkflowCheck> {
  signal.throwIfAborted();
  const invalid = () => new TypeError("Invalid Admetos workflow approval");
  if (!record(approved) || Object.keys(approved).length !== 2 ||
      !Object.hasOwn(approved, "server") || approved.server !== url ||
      !Object.hasOwn(approved, "reviewId") || typeof approved.reviewId !== "string") throw invalid();
  const expected = approved.reviewId;
  const parsed = McpReadWorkflow.safeParse(workflow);
  if (!parsed.success) throw invalid();
  const { reviewId, ...fields } = parsed.data;
  if (reviewId !== expected || reviewId !== await mcpDigest(fields)) throw invalid();
  signal.throwIfAborted();
  const current = await check(fields.steps.map(t => t.name));
  const reads = await Promise.all(current.reads.map(async (row, i): Promise<Observation> => {
    const { name } = row;
    if (row.state !== "listed") return { name, state: row.state };
    const { projection, providerInput } = fields.steps[i]!;
    if (await mcpReadProjection(name, row.details, providerInput) !== projection) return { name, state: "changed" };
    return { name, state: providerInput ? "review_input" : "matches", details: row.details };
  }));
  signal.throwIfAborted();
  const state = reads.some(t => t.state !== "matches" && t.state !== "review_input") ? "blocked"
    : reads.some(t => t.state === "review_input") ? "review_input" : "matches";
  return { id: fields.id, reviewId, state, reads,
    ...(current.readCheck === 2 && state !== "blocked" ? { prepared: current } : {}) };
}
