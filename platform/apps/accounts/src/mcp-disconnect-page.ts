import type { DisconnectReview, PersonalConnections } from "./mcp-disconnect.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, emptyState, panel, view } from "./ui.js";

const route = "/mcp-permissions/disconnect";
const permissions = (org: string, target?: string) => "/mcp-permissions?" + new URLSearchParams({
  org, ...(target ? { target } : {}),
});
export const connectionsUrl = (org: string, after?: string) => "/mcp-permissions/connections?" + new URLSearchParams({
  org, ...(after ? { after } : {}),
});
const kind = (e: DisconnectReview["entry"]) => e.task ? "One-time OAuth task" :
  e.firstReads ? "First read approval" : "OAuth consent";

export function disconnectButton(org: string, target: string, label?: string) {
  return `<form method="post" action="${route}">
    ${hidden("org", org)}${hidden("target", target)}${hidden("intent", "review")}
    ${button("Review disconnection", label ? `aria-label="Review disconnection · ${esc(label)}"` : "")}</form>`;
}

export function personalConnectionsPage({ workspace, slug, cards, next }: PersonalConnections, after?: string) {
  const title = "Your OAuth connections";
  const entries = cards.map(e => `<div class="ui-sec ui-pad">
      <div class="ui-row-main"><strong class="ui-row-title"><bdi>${esc(e.name)}</bdi></strong>
      <span class="ui-row-meta">${kind(e)} · ID ending ${esc(e.suffix)}${e.listed ? "" : " · Registration inactive"}</span></div>
      <div class="ui-form-row">${e.listed ? `<a href="${esc(permissions(slug, e.target))}">Check permissions</a>` : ""}
      ${disconnectButton(slug, e.target, e.suffix)}</div></div>`).join("");
  return page(title, view({
    title, answer: workspace + " · " + slug, stack: true,
    back: { href: permissions(slug), label: "MCP permissions" },
    bodyHtml: panel({ id: "connections", label: "Saved authorizations", bodyHtml:
      `<div class="ui-pad">These are your OAuth connections in this workspace. The list includes blocked or expired approvals. A client supplies its own name. Check the registration before disconnecting.</div>` +
      (entries || emptyState(after ? "No more connections." : "No saved OAuth connections in this workspace.")),
      footHtml: (after ? `<a href="${esc(connectionsUrl(slug))}">First page</a>` : "") +
        (next ? `<a class="ui-btn rounded-control" href="${esc(connectionsUrl(slug, next))}">More connections</a>` : ""),
    }),
  }), 200, { layout: "console", localReview: true });
}

export function disconnectPage(review: DisconnectReview) {
  const title = "Review disconnection";
  const { entry, workspace, slug, binding, origins } = review;
  const account = connectionsUrl(slug);
  const details = panel({
    id: "authorization", label: kind(entry), note: "ID ending " + entry.suffix,
    bodyHtml: `<div class="ui-pad"><strong class="ui-row-title"><bdi>${esc(entry.name)}</bdi></strong>
      <p>The client supplied this name. Check the workspace and registration.</p>
      ${binding && origins ? `<p>Current callback origins · ${origins.map(o => `<bdi>${esc(o)}</bdi>`).join(", ")}</p>
        <p>Registration fingerprint<br><code>${esc(binding)}</code></p>
        <p>${review.dpop ? "DPoP required" : "Bearer tokens allowed"}</p>` :
        callout("The current registration is unavailable or inactive. You can still disconnect the saved authorization.", "warn")}
    </div>`,
  });
  const confirm = panel({
    id: "disconnect", label: "What will change",
    bodyHtml: `<div class="ui-pad">
      <p>This ends your authorization for this client in <strong>${esc(workspace)}</strong> on every device. It blocks new MCP access with the old grant and stops refresh. Requests already authorized can still finish.</p>
      ${entry.task ? callout("The task ends. Unused tickets, the original approval and its downloadable receipt will no longer be available. Save any receipt you need before continuing.", "warn") :
        entry.firstReads ? callout("The first read approval will end. A future connection needs new consent.", "warn") : ""}
      <p>Your saved tool limits for this registration stay in place, as do workspace reviews and audit history. Other users, other workspaces and access keys are unaffected.</p>
      <p>${entry.listed ? `<a href="${esc(permissions(slug, entry.target))}">Check permissions and receipts</a> · ` : ""}Confirm before ${new Date(review.deadline * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC.</p>
      <form method="post" action="${route}" aria-label="Disconnect this authorization">
        ${hidden("org", slug)}${hidden("target", entry.target)}${hidden("intent", "disconnect")}${hidden("proof", review.proof)}
        <label class="ui-choice ui-consent rounded-control" data-control>
          <input type="checkbox" name="confirm" value="yes" required>
          <span class="ui-row-main"><span class="ui-row-title">End this connection on all my devices in this workspace</span></span>
        </label>
        <div class="ui-foot"><a class="ui-btn rounded-control" href="${esc(account)}">Cancel</a>
          ${button("Disconnect client", "data-destructive")}</div>
      </form></div>`,
  });
  return page(title, view({ title, answer: workspace + " · " + slug, stack: true,
    back: { label: "Your OAuth connections", href: account }, bodyHtml: details + confirm,
  }), 200, { layout: "console", localReview: true });
}

export function disconnectResult(slug: string, status: 200 | 409 | 503) {
  const title = status === 200 ? "Client disconnected" : "Check the connection";
  const message = status === 200 ? notice("Your authorization has ended. To connect again, start a new request from the trusted client.") :
    callout(status === 409 ? "This review is stale or unavailable. Check your saved connections before starting another review." :
      "Accounts could not confirm the result. Check your saved connections and audit before trying again.", "warn");
  return page(title, view({ title, answer: slug, bodyHtml: `<div class="ui-pad">${message}
    <a href="${esc(connectionsUrl(slug))}">Your OAuth connections</a></div>`,
  }), status, { layout: "console", localReview: true });
}
