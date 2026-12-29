import { MCP_SELECTION_REASONS, type McpSelectionComparison } from "@admetos/contracts";
import type { SavedBoundary } from "./mcp-boundaries.js";
import { esc, hidden } from "./pages.js";
import { button, callout } from "./ui.js";

/** Separate POST. A preview or unsaved checkboxes cannot affect the file. */
export function receiptForm(org: string, target: string, saved: SavedBoundary, manager: boolean) {
  if (!saved.digest) return "";
  return `<details class="ui-sec">
    <summary class="ui-pad">Saved revision ${saved.revision} · Download receipt</summary>
    <div class="ui-pad">
      <p>This private file includes saved settings on every page, including inactive choices and IDs. It excludes unsaved edits. Other rules can limit access.</p>
      <p>Download before the next edit. Store it privately. Compare the file’s SHA-256 with the entry under ${manager
        ? `<a href="/orgs/${esc(encodeURIComponent(org))}/audit?kind=mcp">Audit log · MCP settings</a>`
        : "Audit log · MCP settings with a workspace admin"}.</p>
      <p><code class="ui-fingerprint">${esc(saved.digest)}</code></p>
      <form method="post" action="/mcp-permissions/receipt" aria-label="Download saved MCP revision">
        ${hidden("org", org)}${hidden("target", target)}${hidden("revision", String(saved.revision))}${hidden("digest", saved.digest)}
        ${button("Download revision " + saved.revision)}
      </form>
    </div>
  </details>`;
}
/** Describe directions across the whole saved rule without exposing stale
 * app names or clients outside this page or the current parent limits. */
export function comparisonNote({ relation, mayExpand, mayReduce, underlying, agentCredentials, ticketRules }: McpSelectionComparison) {
  const labels = { equivalent: "Same limits", narrower: "Narrower limits", broader: "Broader limits", mixed: "Some limits change in each direction" };
  const reasons = (keys: typeof mayExpand) => keys.map(k => MCP_SELECTION_REASONS[k]).join(", ");
  return `<p><strong>All saved pages · ${labels[relation]}</strong></p>
    ${underlying?.identical ? "<p>All choices beneath the safety limit stay the same.</p>" :
      underlying ? callout("Saved choices beneath the safety limit will change. Without that limit · " +
        labels[underlying.relation] + (underlying.mayExpand.length ? " · May allow more · " + reasons(underlying.mayExpand) : ""), "warn") : ""}
    ${ticketRules?.mayExpand.length ? callout("After other limits are lifted, more credentials could qualify · " +
      reasons(ticketRules.mayExpand), "warn") : ""}
    ${agentCredentials?.mayExpand ? callout("This accepts more agent credential types when access is enabled.", "warn") : ""}
    ${agentCredentials?.mayReduce ? "<p>This narrows the accepted agent credential types.</p>" : ""}
    ${mayExpand.length ? callout("May allow more · " + reasons(mayExpand), "warn") : ""}
    ${mayReduce.length ? `<p>May allow less · ${reasons(mayReduce)}</p>` : ""}
    <p>This compares the saved rule with your draft across all times and possible parent settings. Live access also depends on other rules and grants.</p>`;
}
