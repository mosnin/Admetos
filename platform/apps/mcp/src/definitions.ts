import { McpDefinitionPolicy, McpListSelection, mcpDeploymentRoutes, mcpDefinitionDigest, mcpListCatalog } from "@admetos/contracts";
import { MAX_PRODUCT_TOOL_BYTES, argumentNamesMatch, portableSchema, record } from "@admetos/sdk/mcp-wire";

/** A source-controlled release ceiling, never supplied by a caller or a
 * remote server. Compile once per gateway. Do not log unreviewed wire data. */
export function compileDefinitions(policy: unknown) {
  const parsed = McpDefinitionPolicy.safeParse(policy);
  if (!parsed.success) throw Error("Invalid MCP definition review");
  const products = new Map(parsed.data.products.map(p => [p.app, {
    url: p.url, tools: new Map(p.tools.map(t => [t.name, t])), provider: p.tools.some(t => t.providerInput),
    staticReview: p.transport === "service" && p.tools.every(t => !t.providerInput && !t.readTicket),
  }]));
  const encoder = new TextEncoder();
  const check = (app: string, url: string) => {
    const product = products.get(app);
    if (!product || product.url !== url) throw Error("Missing MCP definition review for route");
    return async (item: unknown) => {
      const invalid = () => new DefinitionMismatch();
      if (!record(item) || typeof item.name !== "string") throw invalid();
      const expected = product.tools.get(item.name);
      if (!expected || encoder.encode(JSON.stringify(item)).length > MAX_PRODUCT_TOOL_BYTES) throw invalid();
      const schema = item.inputSchema;
      if (!record(schema) || schema.type !== "object" || !record(schema.properties) ||
          schema.additionalProperties !== false || !argumentNamesMatch(schema, schema.properties) ||
          !portableSchema(schema)) throw invalid();
      if (expected.digest !== await mcpDefinitionDigest(item, expected.providerInput)) throw invalid();
      return expected.providerInput ? undefined : expected.digest;
    };
  };
  // Only the static per-product namespace is reusable. Keep the exact
  // expected bits local to the request, including for partial grants.
  const catalogs = new Map<string, ReturnType<typeof mcpListCatalog>>();
  async function checkListing(app: string, url: string, names: readonly string[], claim: unknown) {
    const product = products.get(app);
    if (!product || product.url !== url) throw new DefinitionMismatch();
    let catalog = catalogs.get(app);
    if (!catalog) {
      catalog = mcpListCatalog(app, [...product.tools.values()]);
      catalogs.set(app, catalog);
    }
    const view = McpListSelection.parse(claim);
    const expected = await catalog.issue(names);
    if (view.count !== expected.count || view.catalog !== expected.catalog || view.bits !== expected.bits) {
      throw new DefinitionMismatch();
    }
  }
  return {
    check, checkListing, routes: mcpDeploymentRoutes(parsed.data),
    hasProvider: (app: string) => products.get(app)?.provider === true,
    staticReview: (app: string) => products.get(app)?.staticReview === true,
  };
}

export function definitionChecks(policy: unknown) {
  return compileDefinitions(policy).check;
}

export type CheckDefinition = ReturnType<ReturnType<typeof definitionChecks>>;
export type CheckListing = ReturnType<typeof compileDefinitions>["checkListing"];
export class DefinitionMismatch extends Error {
  constructor() {
    super("Product definition differs from its review");
    this.name = "DefinitionMismatch";
  }
}
