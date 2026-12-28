import { MCP_SAFETY, type McpSafety } from "@admetos/contracts";
import { comparisonNote } from "./mcp-receipt-page.js";
import type { SafetyEditor, SafetyReview } from "./mcp-safety.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, panel, view } from "./ui.js";

const levels = {
  paused: ["Paused", "Block all new product and workspace graph access."],
  basic: ["Basic reads only", "Allow eligible product reads with read-specific scopes. Exclude mixed-use scopes and the workspace graph."],
  reads: ["Product reads only", "Also allow eligible reads with mixed-use scopes such as connections:use and drive:app. Block other actions and the workspace graph."],
  normal: ["Use saved permissions", "Remove this extra restriction. Existing permissions can include writes, paid actions and workspace graph access."],
} as const;

export const safetyName = (level?: McpSafety) => levels[level ?? "normal"][0];
export const safetyUrl = (org: string, target: string) => "/mcp-safety?" + new URLSearchParams({ org, target }).toString();

export function safetyPage(e: SafetyEditor, options: { review?: SafetyReview; saved?: boolean; error?: string; status?: number } = {}) {
  const { review, saved, error, status } = options;
  const { option, selected: { boundary, revision } } = e;
  const query = new URLSearchParams({ org: e.org.slug, target: option.value }).toString();
  const title = "MCP safety limit";
  const fields = hidden("org", e.org.slug) + hidden("target", option.value) + hidden("revision", String(revision));
  const configured = boundary.mode === "inherit" ? "Inherit · applies to current and future eligible tools"
    : boundary.mode === "off" ? "Turned off" : boundary.apps.length + " selected apps · Graph " + (boundary.graph ? "on" : "off");
  const current = panel({
    id: "current", label: "Current limit", note: "Revision " + revision,
    bodyHtml: `<div class="ui-pad"><h2>${safetyName(boundary.safety)}</h2>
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
  const confirm = review && panel({
    id: "confirm", label: "Review change",
    bodyHtml: `<form method="post" class="ui-pad" action="/mcp-safety">${fields}${hidden("step", "apply")}
      ${hidden("until", String(review.until))}${hidden("proof", review.proof)}${hidden("safety", review.value)}
      <h2>${safetyName(boundary.safety)} → ${safetyName(review.boundary.safety)}</h2>
      <p>${levels[review.boundary.safety ?? "normal"][1]}</p>${comparisonNote(review.comparison)}
      ${review.relax ? callout("Saved settings may have changed during the restriction. Check the current choices before restoring access.", "warn") +
        '<label class="ui-choice ui-consent rounded-control"><input type="checkbox" name="resume" value="yes" required><span>I reviewed the saved permissions and want to allow this change.</span></label>' : ""}
      <p>Confirm before ${new Date(review.until * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC.</p>
      <div class="ui-form-row">${button("Apply limit")}<a href="${esc(safetyUrl(e.org.slug, option.value))}">Cancel</a></div></form>`,
  });
  return page(title, view({
    title, answer: e.org.name + " · " + option.label, stack: true,
    back: { href: "/mcp-permissions?" + query, label: "Review saved permissions" },
    bodyHtml: (error ? callout(esc(error), "bad") : saved ? notice("Safety limit saved.") : "") + current + (confirm || choose),
  }), status, { layout: "console", localReview: true });
}
