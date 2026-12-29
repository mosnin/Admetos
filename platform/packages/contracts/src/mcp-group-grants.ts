/** Private RFC 8693 exchange for the actions in ONE approved read group.
 * The envelope is never a bearer. Each JWT still covers just one exact
 * call, one audience and one independently authorized set of scopes. */
import { z } from "zod";
import { Slug } from "./ids.js";
import { MCP_ACCESS_VERSION } from "./mcp-access.js";
import { canonicalMcpReadName } from "./mcp-read-check.js";
import { MCP_READ_GROUP_LIMIT } from "./mcp-read-group.js";
import { McpFixedReadProof } from "./mcp-read-inputs.js";
import { federatedToolName } from "./mcp.js";
import { Sha256Ref, ToolName } from "./policy.js";

export const MCP_GROUP_GRANTS_RESOURCE = "urn:admetos:mcp:group-grants";
export const MCP_GROUP_GRANTS_TYPE = "urn:admetos:params:oauth:token-type:mcp-group-grants";
export const MCP_GROUP_GRANTS_REQUEST_BYTES = 4096;
export const MCP_GROUP_GRANTS_RESPONSE_BYTES = 64 * 1024;

const hash = Sha256Ref.length(71);
const org = z.strictObject({ id: z.string().min(1).max(256), slug: Slug });
const common = { v: z.literal(1), accessVersion: z.literal(MCP_ACCESS_VERSION), org, requireAllTickets: z.literal(true).optional() };
const row = z.strictObject({
  app: Slug.refine(app => app !== "admetos"),
  permit: z.strictObject({
    v: z.literal(1), purpose: z.literal("call"), effect: z.literal("read"), tool: ToolName,
    authority: hash, destination: hash, request: hash, fixedInput: McpFixedReadProof.optional(),
  }),
}).refine(({ app, permit }) => (!permit.fixedInput || permit.fixedInput.app === app) &&
  !!canonicalMcpReadName(federatedToolName(app, permit.tool)));

export const McpGroupGrantsRequest = z.strictObject({
  ...common, nonce: z.uuidv4().length(36), calls: z.array(row).min(2).max(MCP_READ_GROUP_LIMIT),
}).refine(({ calls }) => new Set(calls.map(r => r.permit.request)).size === calls.length &&
  new Set(calls.map(r => federatedToolName(r.app, r.permit.tool))).size === calls.length);
export type McpGroupGrantsRequest = z.infer<typeof McpGroupGrantsRequest>;

// One positional slot per request. Null is a member refusal. No error
// details or reason oracle. Unknown slots or missing rows fail the group.
const issued = z.strictObject({
  scope: z.string().min(1).max(2048).regex(/^[\x21\x23-\x5b\x5d-\x7e]+(?: [\x21\x23-\x5b\x5d-\x7e]+)*$/),
  access_token: z.string().min(1).max(16384).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
export const McpGroupGrantsEnvelope = z.strictObject({
  ...common, request: hash, entries: z.array(issued.nullable()).min(2).max(MCP_READ_GROUP_LIMIT),
}).refine(({ entries, requireAllTickets }) => {
  const tokens = entries.flatMap(e => e ? [e.access_token] : []);
  return new Set(tokens).size === tokens.length && (!requireAllTickets || tokens.length === 0 || tokens.length === entries.length);
});
export type McpGroupGrantsEnvelope = z.infer<typeof McpGroupGrantsEnvelope>;
