import { MCP_GRAPH_SCOPE, MCP_PILOT_READ_SCOPES, MCP_SPEND_SCOPES, SCOPES, type Scope } from "@admetos/contracts";
import type { McpConsent } from "./mcp-consent.js";
import { chooseReadForm } from "./mcp-consent-reads-page.js";
import { togetherNotice } from "./mcp-read-fields.js";
import { esc, hidden, page } from "./pages.js";
import { button, callout, panel, stateWord, view } from "./ui.js";

function group(scope: Scope) {
  if (scope === "offline_access") return "Stay connected";
  if (scope === MCP_GRAPH_SCOPE) return "Shared workspace data";
  if (MCP_SPEND_SCOPES.includes(scope)) return "Paid operations";
  if (MCP_PILOT_READ_SCOPES.includes(scope)) return "Read workspace data";
  return "Actions and other permissions";
}
const order = ["Stay connected", "Read workspace data", "Shared workspace data", "Actions and other permissions", "Paid operations"];
const explanations: Partial<Record<Scope, string>> = {
  offline_access: "Allow this client to refresh access without asking you to sign in again.",
  "events:read": "Read shared records, links, briefs and agent fitness across apps, subject to your graph limits.",
  "drive:app": "Allow this app to store and manage its own attachments in your workspace’s Drive.",
};

/** A separate script-free choice for each optional scope. The client
 * supplied its own label. Keep it distinct from the platform's identity. */
export function mcpConsentPage(review: McpConsent, client: string, invalid = false) {
  const { scopes, previous, replacing, returnsTo, protocol } = review;
  const login = scopes.includes("openid");
  const signInOnly = review.requiresTickets && !review.ticketed;
  const sections = signInOnly ? "" : order.map(label => {
    const here = scopes.filter(s => s !== "openid" && group(s) === label && (!review.ticketed || previous.includes(s)));
    if (!here.length) return "";
    const caution = label === "Paid operations" ? "Can spend" : label === "Shared workspace data" ? "Across apps" : "";
    return `<fieldset class="ui-sec"><legend class="ui-sec-h">${esc(label)}${caution ? stateWord(caution, "warn") : ""}</legend>
      <ul class="ui-choices" role="list"${here.length > 1 ? " data-cols" : ""}>${here.map(s => `<li>
        <label class="ui-choice ui-consent rounded-control" data-control>
          <input type="checkbox" name="permission" value="${esc(s)}"${previous.includes(s) ? " checked" : ""}>
          <span class="ui-row-main"><span class="ui-row-title">${esc(explanations[s] ?? SCOPES[s])}</span>
            <span class="ui-row-meta">${esc(s)}${previous.includes(s) ? " · Previously allowed" : ""}</span></span>
        </label></li>`).join("")}</ul></fieldset>`;
  }).join("");
  const details = `<div class="ui-pad">
    <div class="ui-row-main"><strong class="ui-row-title">Returns to ${esc(returnsTo)}</strong>
      <span class="ui-row-meta">${returnsTo !== protocol ? esc(protocol.replace(/:$/, "").toUpperCase()) + " · " : ""}The client supplied its own name. Check the destination before you continue.</span></div>
    <div>${review.dpop ? "This client must prove it holds its private key with every MCP request (DPoP)." :
      "This registration can use bearer tokens. Anyone who has one may be able to use the selected access."}</div>
    ${signInOnly ? callout("This workspace requires a separate ticket for each tool. " +
      (review.registrationNeeds === "proof" ? "For product access, use a client registered for DPoP." :
        review.registrationNeeds === "review" ? "An administrator must review this registration first. After approval, disconnect and reconnect the same registration." :
        review.canChooseTickets ? "Choose one-time reads for product access." :
        replacing ? "To approve a new task, disconnect this client in Accounts and reconnect with read permissions." :
          "Start again from your client with read permissions to choose one-time reads.") +
      (login ? " Sign-in alone can help an administrator review this registration. It provides no product or graph access." :
        " This request does not include a sign-in permission."), "warn") :
      `<div>${login ? "Signing in is required. Leave every optional permission unchecked to connect without product or graph access." :
      "Choose at least one permission to continue. Only allow access this client needs."}</div>`}
    ${replacing ? callout("Allowing this request replaces your previous permissions for this client in this workspace. Unchecked or omitted scopes will no longer be available for new MCP calls.", "warn") : ""}
    ${invalid ? callout("No changes were saved. Check the requested permissions and choose again.", "warn") : ""}
  </div>`;
  const body = panel({
    id: "client", label: client, note: "MCP client",
    bodyHtml: `${details}${review.canChooseReads ? `<div class="ui-pad ui-sec">
      <strong>Limit this connection to specific reads</strong>
      <p>Choose tools or paste a read list. Review the minimum permissions and an expiry before connecting. This separate option ignores the checkboxes below.</p>
      ${chooseReadForm(review, "Choose specific reads")}
      </div>` : ""}
      ${review.canChooseTickets ? `<div class="ui-pad ui-sec">
        <strong>One ticket per selected tool</strong>
        <p>Choose up to 12 reads and the exact arguments for each. Each tool can be used once across sign-ins and refreshes. This task stays within your current limits and leaves your saved permissions unchanged.</p>
        ${chooseReadForm(review, "Choose one-time reads", undefined, true)}
      </div>` : ""}
      <form method="post" action="/consent" aria-label="Choose MCP permissions">
      ${hidden("oauth_query", review.oauthQuery)}${hidden("mcp_review", review.stamp)}
      ${review.ticketed && review.firstEnd ? `<div class="ui-pad ui-sec">
        <strong>One ticket per selected tool · ends ${new Date(review.firstEnd * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC</strong>
        <p>This sign-in keeps the original tools, arguments and deadline. Refresh and sign-in share any remaining tickets. Only previously approved permissions are shown. To approve a new task, disconnect this client in Accounts first.</p>
        ${review.issueTogether ? callout(togetherNotice, "warn") : ""}
        ${review.changedRegistration || review.firstEnd <= Date.now() / 1000
          ? callout("This task has ended or its registration changed. Deny and check your connection in Accounts.", "warn") : ""}
      </div>` : !signInOnly && review.firstEnd ? `<div class="ui-pad ui-sec">
        <strong>First read limit · ends ${new Date(review.firstEnd * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC</strong>
        ${review.changedRegistration ? callout("The client registration changed. Its first read approval no longer works. Deny this request if you cannot verify the change. Review the destination and your current limits before considering a new grant.", "warn") :
          "<p>Keep this limit for the original tools and deadline. You can reduce permissions or change refresh. A new product permission requires a separate decision below.</p>"}
        <label class="ui-choice ui-consent rounded-control" data-control>
          <input type="checkbox" name="useCurrent" value="yes">
          <span class="ui-row-main"><span class="ui-row-title">Remove the first read limit for new sign-ins</span>
          <span class="ui-row-meta">This sign-in and future ones will use your editable MCP permissions and the scopes you allow. This can enable additional tools or actions. Check client settings revision ${review.selectionRevision} in Accounts first. Earlier authorizations keep their original limit.</span></span>
        </label>
      </div>` : ""}
      ${sections}
      <div class="ui-pad">Installed apps and workspace rules can limit access further. Review individual tools and graph reads in Accounts.</div>
      <div class="ui-foot">${button("Deny", 'name="accept" value="false"')}${signInOnly && !login ? "" : button(signInOnly ? "Sign in only" : "Allow selected", 'name="accept" value="true" data-primary')}</div>
    </form>`,
  });
  return page("Connect an MCP client", view({
    title: "Connect an MCP client", answer: review.workspace + " · " + review.slug, bodyHtml: body, stack: true,
  }), invalid ? 400 : 200, { layout: "console" });
}
