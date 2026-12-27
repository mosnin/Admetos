import { z } from "zod";
import { mcpDigest } from "./mcp-access.js";
import { APP_ROLE, type AccessTokenClaims } from "./tokens.js";
import { MCP_GATEWAY_APP, McpGraphTool } from "./mcp.js";
import { ObjectUrn } from "./objects.js";

/** Only the Events read adapter accepts this audience. It is neither a
 * general Events bearer nor an application token. */
export const MCP_GRAPH_AUDIENCE = "urn:admetos:mcp:graph";
export const MCP_GRAPH_SCOPE = "events:read";
export const MCP_GRAPH_TTL_SECONDS = 30;
export const MCP_GRAPH_BRIEF = Object.freeze({ depth: 2, limit: 60 });
export const MCP_GRAPH_FITNESS_MAX = 50;
export const MCP_GRAPH_CURSOR_MAX = 1024;
const Links = z.strictObject({
  tool: z.literal("admetos_related"), urn: ObjectUrn,
  direction: z.enum(["incoming", "outgoing", "both"]),
  limit: z.number().int().min(1).max(100),
  // URLSearchParams would turn an unpaired surrogate into U+FFFD.
  after: z.string().min(1).max(MCP_GRAPH_CURSOR_MAX).refine(v => !/[\uD800-\uDFFF]/u.test(v)).optional(),
});
const Fitness = z.strictObject({
  tool: z.literal("admetos_fitness"), urn: ObjectUrn.optional(),
  days: z.number().int().min(1).max(365),
  limit: z.number().int().min(1).max(MCP_GRAPH_FITNESS_MAX).optional(),
});
const Read = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("admetos_object"), urn: ObjectUrn }),
  Links,
  z.strictObject({ tool: z.literal("admetos_brief"), urn: ObjectUrn }),
  Fitness,
]).refine(r => r.tool !== "admetos_fitness" || (r.urn === undefined) !== (r.limit === undefined));
export type McpGraphRead = z.infer<typeof Read>;

export const McpGraphPermit = z.strictObject({
  v: z.literal(1), purpose: z.literal("graph"), tool: McpGraphTool,
  request: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});
export type McpGraphPermit = z.infer<typeof McpGraphPermit>;

/** Check a verified token's shape and deadline. This predicate is also
 * useful to check issuer responses before forwarding. It cannot verify
 * signatures or establish trust in a bearer by itself. */
export function mcpGraphAuthority(claims: AccessTokenClaims, raw: unknown) {
  const now = Math.floor(Date.now() / 1000);
  if (claims.aud !== MCP_GRAPH_AUDIENCE || claims.app !== MCP_GATEWAY_APP || claims.client_id !== MCP_GATEWAY_APP ||
      claims.sub !== MCP_GATEWAY_APP || claims.org.role !== APP_ROLE || claims.org.teams !== undefined ||
      claims.org.membershipVersion !== undefined || claims.sid !== undefined || claims.act !== undefined ||
      claims.scope !== MCP_GRAPH_SCOPE || claims.iat > now + 5 || claims.exp <= now ||
      claims.exp <= claims.iat || claims.exp - claims.iat > MCP_GRAPH_TTL_SECONDS) return;
  const permit = McpGraphPermit.safeParse(raw);
  return permit.success ? permit.data : undefined;
}

const objects = "/v1/objects/";
const nodes = "/v1/graph/nodes/";
const neighbours = "/v1/graph/neighbours";
const links = "/v1/links";
const fitness = "/v1/fitness/agents";

/** One encoding shared with the HTTP adapter. No input chooses an origin.
 * A list cursor is an opaque string, never concatenated into a query. */
export const mcpGraphRoute = Object.freeze({
  object: (urn: string) => objects + urn,
  node: (urn: string) => nodes + urn,
  neighbours(urn: string, options: { depth: number; limit: number }) {
    const params = new URLSearchParams({ urn, depth: String(options.depth), limit: String(options.limit) });
    return neighbours + "?" + params;
  },
  links(urn: string, q: Omit<z.infer<typeof Links>, "tool" | "urn">) {
    const params = new URLSearchParams({ urn, direction: q.direction, limit: String(q.limit) });
    if (q.after !== undefined) params.set("after", q.after);
    return links + "?" + params;
  },
  fitness(q: Omit<z.infer<typeof Fitness>, "tool">) {
    const params = new URLSearchParams({ days: String(q.days) });
    if (q.urn) return fitness + "/" + q.urn + "?" + params;
    params.set("limit", String(q.limit));
    return fitness + "?" + params;
  },
});

function targets(read: McpGraphRead) {
  switch (read.tool) {
    case "admetos_object": return [mcpGraphRoute.object(read.urn)];
    case "admetos_related": return [mcpGraphRoute.links(read.urn, read)];
    case "admetos_brief": return [mcpGraphRoute.node(read.urn), mcpGraphRoute.neighbours(read.urn, MCP_GRAPH_BRIEF)];
    case "admetos_fitness": return [mcpGraphRoute.fitness(read)];
  }
}

const digest = (tool: McpGraphTool, paths: string[]) => mcpDigest(["admetos.graph/v1", tool, "GET", paths]);

/** Only a method name and digest cross the issuer boundary. No URN, query,
 * cursor, record content or product credentials enter the exchange. */
export async function mcpGraphPermit(read: McpGraphRead): Promise<McpGraphPermit> {
  const plan = Read.parse(read);
  return { v: 1, purpose: "graph", tool: plan.tool, request: await digest(plan.tool, targets(plan)) };
}

function identify(path: string, params: URLSearchParams) {
  if (path.startsWith(objects)) return { tool: "admetos_object", urn: path.slice(objects.length) };
  if (path.startsWith(nodes)) return { tool: "admetos_brief", urn: path.slice(nodes.length) };
  if (path === neighbours) return { tool: "admetos_brief", urn: params.get("urn") };
  if (path === links) return {
    tool: "admetos_related", urn: params.get("urn"), direction: params.get("direction"),
    limit: Number(params.get("limit")), after: params.get("after") ?? undefined,
  };
  if (path === fitness) return {
    tool: "admetos_fitness", days: Number(params.get("days")), limit: Number(params.get("limit")),
  };
  if (path.startsWith(fitness + "/")) return {
    tool: "admetos_fitness", days: Number(params.get("days")), urn: path.slice(fitness.length + 1),
  };
}

/** Reconstruct the operation independently from the actual Events request.
 * Require exact serialization before checking the digest. Either half of
 * a brief must give the same two fixed targets for the same root record. */
export async function mcpGraphAllows(permit: McpGraphPermit, request: Request) {
  if (request.method !== "GET" || request.body !== null || request.url.length > 16_384) return false;
  const url = new URL(request.url);
  // URL.search and URL.hash collapse a bare trailing ? or #. Compare
  // the original wire spelling too so there is just one accepted route.
  if (request.url !== url.origin + url.pathname + url.search) return false;
  const read = Read.safeParse(identify(url.pathname, url.searchParams));
  if (!read.success || read.data.tool !== permit.tool) return false;
  const paths = targets(read.data);
  return paths.includes(url.pathname + url.search) && await digest(read.data.tool, paths) === permit.request;
}
