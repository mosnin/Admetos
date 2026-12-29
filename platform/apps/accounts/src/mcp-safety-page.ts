import { MCP_SAFETY, type McpApprovalMinimum, type McpSafety } from "@admetos/contracts";
import { agentChoice, agentChoices, agentRule } from "./mcp-agent-labels.js";
import { approvalLabel } from "./mcp-approval-labels.js";
import { comparisonNote } from "./mcp-receipt-page.js";
import { approvalFields, type SafetyEditor, type SafetyReview } from "./mcp-safety.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, panel, select, view } from "./ui.js";

const levels = {
  paused: ["Paused", "Block all new product and workspace graph access."],
  basic: ["Basic reads only", "Allow eligible product reads with read-specific scopes. Exclude mixed-use scopes and the workspace graph."],
  reads: ["Product reads only", "Also allow eligible reads with mixed-use scopes such as connections:use and drive:app. Block other actions and the workspace graph."],
  normal: ["Use saved permissions", "Remove this extra restriction. Existing permissions can include writes, paid actions and workspace graph access."],
} as const;

export const safetyName = (level?: McpSafety) => levels[level ?? "normal"][0];
const reviewName = (required?: true) => required ? "Matching preview required" : "No extra requirement here";
const reviewDetails = "Changes must match a recent preview on this connection. Direct actions, credential tools, automatic undo and older products without complete tool permissions are blocked. Existing read and graph limits stay in force.";
const reviewWarning = "An agent can request a preview itself. Set an approval minimum if a person must decide.";
export const safetyUrl = (org: string, target: string) => "/mcp-safety?" + new URLSearchParams({ org, target }).toString();

const approvalDetails = "Every change needs a matching preview while any minimum applies. Direct actions, credential tools and automatic undo are blocked. Govern must collect independent approvals before execution. Other policies can require more or deny the action.";
const approvalCaution = "The requester, anyone they act through and agents cannot count. Owners count as admins. If too few other people qualify or the approval service is unavailable, the action cannot run.";

function counts(title: string, names: readonly string[], minimum?: McpApprovalMinimum) {
  const input = (id: string, label: string, value = 0) => select({
    id, label, attrs: `name="${id}" required`,
    optionsHtml: [0, 1, 2, 3, 4, 5].map(n => `<option value="${n}"${n === value ? " selected" : ""}>${n}</option>`).join(""),
  });
  return `<fieldset class="ui-sec"><legend class="ui-sec-h">${title}</legend><div class="ui-form-row ui-pad">
    ${input(names[0]!, "People", minimum?.people)}${input(names[1]!, "Of whom admins", minimum?.admins)}
  </div></fieldset>`;
}

export function safetyPage(e: SafetyEditor, options: { review?: SafetyReview; saved?: boolean; error?: string; status?: number } = {}) {
  const { review, saved, error, status } = options;
  const { option, selected: { boundary, revision } } = e;
  const query = new URLSearchParams({ org: e.org.slug, target: option.value }).toString();
  const title = "MCP safety limit";
  const fields = hidden("org", e.org.slug) + hidden("target", option.value) + hidden("revision", String(revision));
  const configured = boundary.mode === "inherit" ? "Inherit · applies to current and future eligible tools"
    : boundary.mode === "off" ? "Turned off" : boundary.apps.length + " selected apps · Graph " + (boundary.graph ? "on" : "off");
  const workspace = e.selected.workspaceAgents;
  const agent = option.target.kind === "agent";
  const details = {
    inherit: "Use the workspace credential rule. General agent access can include changes and graph tools.",
    selected: "Require a short Govern read list. The arguments can vary.",
    fixed: "Require the list and exact arguments. A tool can run more than once.",
    once: "Require exact arguments and one ticket per selected tool in this grant. A lost response can spend a ticket. A new grant starts a new allowance.",
  };
  const rule = (local = boundary) => agentRule(workspace, local.agentReads);
  const current = panel({
    id: "current", label: "Current limit", note: "Revision " + revision,
    bodyHtml: `<div class="ui-pad"><h2>${safetyName(boundary.safety)}</h2>
    ${agent ? `<p>Workspace credential rule · ${agentRule(workspace)}</p>
      <p>This agent · ${agentChoice(boundary.agentReads)}</p>
      <p>Combined credential rule · ${rule()}</p>` : ""}
    <p>Changes · ${reviewName(boundary.changeApproval ? true : boundary.requireChangeReview)}</p>
    ${boundary.inputLimits ? callout("Input limits also require a matching preview in affected apps. A safety edit keeps these limits.") : ""}
    <p>${approvalLabel(boundary.changeApproval)}${boundary.changeApproval ? ". Approval also requires a matching preview." : ""}</p>
    <p>${esc(configured)}</p><p>Keep all saved choices, including those on other pages. A change applies to new access checks until you change it again. Already signed requests can finish.</p>
    <p>Other limits, deadlines, grants and record permissions still apply. Neither read option permits paid scopes, credentials or older products without explicit tool permissions. Reads can disclose private information.</p></div>`,
  });
  const choose = panel({
    id: "limits", label: "Change the limit",
    bodyHtml: !e.room ? callout("This earlier selection uses all available space. Save a smaller selection first. Turn off blocks access and replaces the saved selection.", "warn") :
      `<form method="post" action="/mcp-safety">${fields}${hidden("step", "review")}
      <fieldset class="ui-sec"><legend class="ui-sec-h">Choose a different limit</legend>
      <ul class="ui-choices" role="list">${[...MCP_SAFETY, "normal" as const].map(value => {
        const [name, detail] = levels[value];
        return `<li><label class="ui-choice ui-consent rounded-control" data-control>
          <input type="radio" name="safety" value="${value}"${value === (boundary.safety ?? "normal") ? " disabled" : " required"}>
          <span class="ui-row-main"><span class="ui-row-title">${name}${value === (boundary.safety ?? "normal") ? " · Current" : ""}</span>
          <span class="ui-row-meta">${detail}</span></span></label></li>`;
      }).join("")}</ul></fieldset><div class="ui-pad">${button("Review limit")}</div></form>`,
  });
  const changes = panel({
    id: "changes", label: "How changes are submitted",
    bodyHtml: !e.reviewRoom ? callout("To add a preview requirement, save a smaller selection first.", "warn") :
      `<form method="post" action="/mcp-safety" class="ui-pad">${fields}${hidden("step", "review")}
       ${hidden("changeReview", boundary.requireChangeReview ? "inherit" : "require")}
       <h2>${boundary.changeApproval ? "Separate preview rule · " : ""}${reviewName(boundary.requireChangeReview)}</h2>
       <p>${reviewDetails}</p><p>${reviewWarning}</p>
       ${boundary.changeApproval ? "<p>The approval minimum keeps the preview in force regardless of this separate choice.</p>" : ""}
       <p>This choice stays in effect during a pause. Removing it here preserves requirements at other levels.</p>
       ${button(boundary.requireChangeReview ? "Review removing the requirement" : "Review requiring a preview")}</form>`,
  });
  const approvals = panel({
    id: "approvals", label: "Independent approvals",
    bodyHtml: !e.approvalRoom ? callout("Save a smaller selection to set an approval minimum.", "warn") :
      `<form method="post" action="/mcp-safety">${fields}${hidden("step", "review")}
        <div class="ui-pad"><h2>${approvalLabel(boundary.changeApproval)}</h2>
        <p>Set the minimum number of people and how many of them must be admins. Use zero for no extra requirement. Each count for irreversible actions must be at least as high as the count for ordinary writes.</p>
        <p>Irreversible actions include destructive operations, external actions and writes marked irreversible.</p></div>
        ${counts("Ordinary writes", approvalFields.slice(0, 2), boundary.changeApproval?.changes)}
        ${counts("Irreversible actions", approvalFields.slice(2), boundary.changeApproval?.irreversible)}
        <div class="ui-pad"><p>${approvalDetails}</p><p>${approvalCaution}</p>
          ${button("Review approval requirements")}</div></form>`,
  });
  const credentials = !agent ? "" : panel({
    id: "agent-credentials", label: "Agent credentials",
    bodyHtml: !e.approvalRoom ? callout("Save a smaller selection to set an agent credential rule.", "warn") :
      `<form method="post" action="/mcp-safety">${fields}${hidden("step", "review")}
      <fieldset class="ui-sec"><legend class="ui-sec-h">Choose a rule for this agent</legend>
      <p class="ui-pad">The stricter workspace or agent rule applies. Each read requirement blocks general tokens, changes and graph tools. Keep broader saved permissions under review.</p>
      <ul class="ui-list">${(Object.keys(agentChoices) as (keyof typeof agentChoices)[]).map(value => {
        const held = value === (boundary.agentReads ?? "inherit");
        return `<li><label class="ui-choice"><input type="radio" name="agentReads" value="${value}"${held ? " disabled" : " required"}>
          <span class="ui-row-main"><span class="ui-row-title">${agentChoices[value]}${held ? " · Current" : ""}</span>
          <span class="ui-row-meta">${details[value]}</span></span></label></li>`;
      }).join("")}</ul></fieldset><div class="ui-pad">${button("Review agent credentials")}</div></form>`,
  });
  const route = review?.control === "changeReview";
  const change = review && (review.control === "agentReads"
    ? `<h2>${agentChoice(boundary.agentReads)} → ${agentChoice(review.boundary.agentReads)}</h2>
      <p>Combined credential rule after saving · ${rule(review.boundary)}</p>
      <p>${details[review.boundary.agentReads ?? "inherit"]}</p>
      <p>The stricter rule applies. Check saved permissions before changing either rule. Existing tickets can finish.</p>`
    : review.control === "changeApproval"
    ? `<h2>${approvalLabel(review.boundary.changeApproval)}</h2><p>Previously · ${approvalLabel(boundary.changeApproval)}</p>
       <p>${review.boundary.changeApproval ? approvalDetails : "Other requirements still apply. Removing this minimum can also restore direct actions and automatic undo."}</p>
       <p>${approvalCaution}</p><p>Safety limit stays at ${safetyName(boundary.safety)}.</p>`
    : route
    ? `<h2>${reviewName(boundary.requireChangeReview)} → ${reviewName(review.boundary.requireChangeReview)}</h2>
       <p>${review.relax ? "Saved permissions could allow direct actions, credentials and automatic undo. Any other preview requirements still apply." : reviewDetails}</p>
       <p>${reviewWarning}</p><p>Safety limit stays at ${safetyName(boundary.safety)}.</p>`
    : `<h2>${safetyName(boundary.safety)} → ${safetyName(review.boundary.safety)}</h2>
       <p>${levels[review.boundary.safety ?? "normal"][1]}</p><p>Changes · ${reviewName(boundary.changeApproval ? true : boundary.requireChangeReview)}</p>`);
  const confirm = review && panel({
    id: "confirm", label: "Review change",
    bodyHtml: `<form method="post" class="ui-pad" action="/mcp-safety">${fields}${hidden("step", "apply")}
      ${hidden("until", String(review.until))}${hidden("proof", review.proof)}${review.entries.map(field => hidden(field.key, field.value)).join("")}
      ${change}${comparisonNote(review.comparison)}
      ${review.relax ? callout("Saved settings may have changed during the restriction. Check the current choices before restoring access.", "warn") +
        '<label class="ui-choice ui-consent rounded-control"><input type="checkbox" name="resume" value="yes" required><span>I reviewed the saved permissions and want to allow this change.</span></label>' : ""}
      <p>Confirm before ${new Date(review.until * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC.</p>
      <div class="ui-form-row">${button("Apply limit")}<a href="${esc(safetyUrl(e.org.slug, option.value))}">Cancel</a></div></form>`,
  });
  return page(title, view({
    title, answer: e.org.name + " · " + option.label, stack: true,
    back: { href: "/mcp-permissions?" + query, label: "Review saved permissions" },
    bodyHtml: (error ? callout(esc(error), "bad") : saved ? notice("Safety limit saved.") : "") + current + (confirm || credentials + choose + changes + approvals),
  }), status, { layout: "console", localReview: true });
}
