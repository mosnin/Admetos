import { z } from "zod";
import { McpOAuthTicketApproval } from "./mcp-access.js";
import { mcpDigest } from "./mcp-digest.js";
import { formatMcpReadList, type McpReadList } from "./mcp-read-list.js";

/** Independent of the user's editable client permissions.
 * A separate format prevents passing one receipt off as the other. */
export const MCP_OAUTH_TICKET_FORMAT = "admetos.oauth-tickets/v1";
const opaque = z.string().min(1).max(8192).regex(/^[^\u0000-\u001f\u007f]+$/);
export const McpOAuthTicketReceipt = z.strictObject({
  format: z.literal(MCP_OAUTH_TICKET_FORMAT),
  organizationId: opaque,
  target: z.tuple([z.literal("client"), opaque, opaque]),
  approvedAt: z.int().positive(),
  nonce: z.uuidv4(),
  approval: McpOAuthTicketApproval,
}).refine(r => {
  const duration = r.approval.boundary.expiresAt * 1000 - r.approvedAt;
  return duration > 0 && duration <= 30 * 86400_000 && r.nonce !== r.approval.tickets.inputs.nonce;
});
export type McpOAuthTicketReceipt = z.infer<typeof McpOAuthTicketReceipt>;

/** Commit to each tool's scope assignment as well as the app union.
 * Domain and input salt keep this separate from keys and other tasks. */
export function mcpOAuthReadListDigest(org: string, user: string, client: string, nonce: string, list: McpReadList) {
  if (!org || !user || !client || !nonce || list.principal !== "person") throw new TypeError("Invalid OAuth read review");
  return mcpDigest(["admetos.oauth-read-list/v1", org, user, client, nonce, formatMcpReadList(list)]);
}
