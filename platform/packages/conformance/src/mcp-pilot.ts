import type { McpReadTicket } from "@admetos/contracts";
import { reviewedListingDigest } from "./mcp-review.js";
import { bindMcpReadCatalog, type McpReadBindings } from "@admetos/sdk/mcp";
import { selectMcpTools } from "./mcp-adoption.js";

/** First pass in product CI. The binding keys select the exact local
 * names. Export only the schema listing and review metadata. The separate
 * prepareMcpPilot pass still requires the original, worksheet, independent
 * selection and the listing. No handler, issuer or product ACL is run. */
export async function buildMcpPilotListing(input: unknown, plan: unknown, bindings: McpReadBindings, readTicket?: McpReadTicket) {
  const invalid = () => ({ ok: false as const, problems: [
    "Check the SDK read handlers, their names, declared policy arguments and closed schemas.",
  ] });
  try {
    const selection = await selectMcpTools(input, plan, Object.keys(bindings), readTicket);
    if (!selection.ok) return selection;
    const { candidate, selected, deferred, source } = selection;
    const catalog = bindMcpReadCatalog(candidate, bindings);
    const tools = catalog.tools.map(t => t.wire);
    return {
      ok: true as const, listing: { tools },
      report: {
        app: catalog.appId, selected, deferred, source, ...(readTicket && { readTicket, explicitUntrusted: selection.explicitUntrusted }),
        listingDigest: await reviewedListingDigest(tools),
        runtimeChecked: false as const, approved: false as const,
      },
    };
  } catch {
    // Schema failures may contain implementation details or example data.
    return invalid();
  }
}
