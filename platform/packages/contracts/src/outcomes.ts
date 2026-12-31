import * as z from "zod";
import { PolicyEffect, Sha256Ref, TraceId } from "./policy.js";

/**
 * Indeterminate tool calls (ADR 0038).
 *
 * A forwarded call that left the gateway and got no usable answer may or may
 * not have taken effect. For anything but a read the gateway says exactly
 * that, in this shape, instead of calling the app unavailable: an agent that
 * reads "unavailable" retries, and a retried send is a second send. A call the
 * app provably turned away, or one that never left, still reads as
 * unavailable with "Nothing was run."
 */

/** `_meta` key on a tool result whose outcome is unknown. */
export const INDETERMINATE_META = "com.admetos/indeterminate";

export const IndeterminateCall = z.object({
  status: z.literal("indeterminate"),
  /** The federated tool name, `<app>_<tool>`. */
  tool: z.string(),
  /** The effect the installed declaration gives the tool; never `read`. */
  effect: PolicyEffect.exclude(["read"]),
  /** The same hash a policy request carries, so the call can be matched to its decision and receipt. */
  argumentsHash: Sha256Ref,
  traceId: TraceId,
});
export type IndeterminateCall = z.infer<typeof IndeterminateCall>;

/** True when a tool result says its call may or may not have run. */
export function isIndeterminate(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const meta = (result as { _meta?: unknown })._meta;
  return Boolean(meta && typeof meta === "object" && (meta as Record<string, unknown>)[INDETERMINATE_META] === true);
}
