import { AppManifest, McpDefinitionPolicy, MCP_SCOPES, mcpBinding, type McpProduct } from "@admetos/contracts";
import { recordMcpRelease } from "@admetos/conformance";
import { record } from "@admetos/sdk/mcp-wire";
import { listingFixtures } from "./mcp-fixtures.js";

// Build-time only. Use the exact release fixtures and discard everything
// outside the data needed to rehearse discovery. Do not call an endpoint or load
// a submitted candidate, customer record or private worksheet.
export async function practiceData(registry: unknown, discovery: unknown) {
  const { products, policy } = await reviewedProducts(registry, discovery);
  // Keep the practice artifact independent of registration details.
  return { products: products.map(({ manifest: _manifest, ...sample }) => sample), policy };
}

/** Local source material only. Both the practice server and target
 * compiler must reproduce every static definition and authority pin. */
export async function reviewedProducts(registry: unknown, discovery: unknown) {
  if (!record(discovery) || discovery.format !== "admetos.mcp-discovery" || discovery.version !== 1 ||
    !Array.isArray(discovery.products)) throw Error("Expected the discovery record");
  const reviewed = McpDefinitionPolicy.parse(registry);
  const policy = { format: reviewed.format, products: reviewed.products.filter(p => p.transport === "service") };
  const fixtures = await listingFixtures();
  if (!fixtures.size || fixtures.size !== policy.products.length) throw Error("Incomplete service coverage");
  const products = [];
  for (const entry of policy.products) {
    const input = fixtures.get(entry.app);
    if (!input) throw Error("No matching product fixture");
    const [source, response] = input;
    const { id, name, auth, mcp } = AppManifest.parse(source);
    const listing = record(response) ? response.tools : response;
    if (!mcp || !Array.isArray(listing) || id !== entry.app || !mcp.protocolVersion) throw Error("Invalid product fixture");
    const product: McpProduct = {
      id, mcp: mcp.url, protocolVersion: mcp.protocolVersion, tools: mcp.tools,
      scopes: auth.scopes.filter(s => MCP_SCOPES.includes(s)).sort(),
      agentScopes: [...(auth.agents?.scopes ?? [])].sort(),
    };
    const pin = discovery.products.filter(p => record(p) && p.app === id);
    const result = await recordMcpRelease(source, { registry: reviewed, listing: response });
    if (!result.ok || pin.length !== 1 || !record(pin[0]) || pin[0].ok !== true ||
        pin[0].tools !== listing.length || pin[0].registeredBinding !== await mcpBinding(product) ||
        result.report.registeredBinding !== pin[0].registeredBinding || result.report.listingDigest !== pin[0].listingDigest) {
      throw Error("Practice listing or authority is out of date");
    }
    products.push({ name, product, listing, release: result.report.releaseId, manifest: source });
  }
  return { products, policy };
}
