/** A guard must outlive the gateway's 30-day operation window.
 * Submitted rows have no time-based release. */
export const MCP_COMPLETED_DAYS = 35;

function digest(v: unknown): v is string {
  return typeof v === "string" && /^sha256:[0-9a-f]{64}$/.test(v);
}

/** Use only the exact workspace from a verified principal. In particular,
 * no encoding substitution or truncation may collapse two workspace ids. */
export function checkMcpCommandAddress(operation: string, orgId: string): void {
  if (!digest(operation) || typeof orgId !== "string" || !orgId.length || orgId.length > 512 ||
      /[\0\p{Surrogate}]/u.test(orgId) || new TextEncoder().encode(orgId).length > 512) {
    throw new TypeError("Invalid MCP command identity");
  }
}

export function checkMcpCommandInput(input: unknown): asserts input is string {
  if (!digest(input)) throw new TypeError("Invalid MCP input digest");
}
