import { z } from "zod";
import type { McpCommandEvidence } from "./mcp-access.js";

const states = z.enum(["absent", "submitted", "complete"]);
const productStates = states.or(z.literal("unavailable"));
const guidance = {
  unavailable: "Product evidence is unavailable. Reconcile with the product owner before acting.",
  no_record: "Neither store has a record. Check the original workspace, identity, key, product and provider history. Do not infer a safe retry.",
  one_record: "Only one store has a record. Check timing, retention and restores with the owner. Do not repeat.",
  conflict: "The two records disagree on input. Stop and report the discrepancy to the product owner.",
  acknowledged: "Both stores acknowledge the same input. Check the resulting business record and any provider delivery separately.",
  product_acknowledged: "The product acknowledged matching input. Check the resulting record and any provider delivery. Do not repeat.",
  gateway_acknowledged: "The gateway acknowledged matching input. The product record is unresolved. Check with its owner. Do not repeat.",
  unresolved: "Both stores recorded the same input without completion. Check with the product owner. Do not repeat.",
};
function assess(gateway: z.infer<typeof states>, product: z.infer<typeof productStates>, conflict: boolean): keyof typeof guidance {
  if (product === "unavailable") return "unavailable";
  if (gateway === "absent" || product === "absent") return gateway === product ? "no_record" : "one_record";
  if (conflict) return "conflict";
  if (product === "complete") return gateway === "complete" ? "acknowledged" : "product_acknowledged";
  return gateway === "complete" ? "gateway_acknowledged" : "unresolved";
}

/**
 * Compare primary observations taken at different instants. Never signal a
 * retry, rewrite either ledger or infer downstream delivery. Agreement
 * concerns acceptance by the product and gateway only. No hashes leave
 * the comparison. Callers validate both observations before comparing.
 */
export function compareMcpCommands(gateway: McpCommandEvidence, product?: McpCommandEvidence) {
  const productState = product?.operation === gateway.operation ? product.state : "unavailable";
  const conflict = !!product && product.state !== "absent" && gateway.state !== "absent" && product.digest !== gateway.digest;
  const assessment = assess(gateway.state, productState, conflict);
  return { assessment, guidance: guidance[assessment], productState, retrySafe: false as const };
}
export type McpCommandComparison = ReturnType<typeof compareMcpCommands>;

/** Validate the logical combination. Return only local guidance even
 * when the gateway runs a revision with different wording. */
export const McpOperationReport = z.strictObject({
  state: states, productState: productStates, retentionDays: z.number().int().positive(),
  assessment: z.enum(Object.keys(guidance) as (keyof typeof guidance)[]),
  retrySafe: z.literal(false), guidance: z.string().max(512),
}).refine(r => assess(r.state, r.productState, r.assessment === "conflict") === r.assessment)
  .transform(r => ({ ...r, guidance: guidance[r.assessment] }));
export type McpOperationReport = z.output<typeof McpOperationReport>;
