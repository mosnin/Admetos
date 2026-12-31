import { mcpAddress } from "@admetos/contracts";
import { esc, page } from "./pages.js";
import { connectionsUrl, disconnectButton } from "./mcp-disconnect-page.js";
import { limitsUrl } from "./mcp-effective-page.js";
import type { PersonalConnections } from "./mcp-disconnect.js";
import { emptyState, panel, primaryLink, view } from "./ui.js";

type Workspace = { name: string; slug: string; personal: boolean };

/** The login hint selects a membership. The workspace also checks the returned
 * identity before it lets the person prepare a client for that destination. */
export function workspaceLink(slug: string, tab: "home" | "install" | "tools" | "access" = "home") {
  const returnTo = tab === "home" ? "/" : "/mcp?" + new URLSearchParams({ workspace: slug, view: tab });
  return "https://app.admetos.org/auth/login?" + new URLSearchParams({ org: slug, return_to: returnTo });
}

export function connectPage(orgs: Workspace[], origin: string, selected?: {
  connections: PersonalConnections;
  manager: boolean;
}) {
  const id = selected?.connections.slug;
  const picker = orgs.length
    ? `<div class="account-spaces">${orgs.map(o => `<a href="/connect?org=${esc(encodeURIComponent(o.slug))}"${o.slug === id ? ' aria-current="page"' : ""}>
        <span><bdi>${esc(o.name)}</bdi><small>${o.personal ? "Personal" : "Workspace"} · ${esc(o.slug)}</small></span>
        <span aria-hidden="true">${o.slug === id ? "✓" : "→"}</span>
      </a>`).join("")}</div>`
    : emptyState("Create a workspace to connect an assistant.", primaryLink("Open account", "/"));
  const chooser = panel({ id: "workspace-choices", label: selected ? "Switch workspace" : "Select a workspace", bodyHtml: picker });
  const title = "Connect an assistant";
  const back = { href: "/", label: "Your account" };
  const review = { layout: "console" as const, localReview: true as const };
  if (!selected) return page(title, view({
    title, back, answer: "Choose the workspace whose permissions you want to use.", bodyHtml: chooser, stack: true,
  }), 200, review);

  const { slug, workspace, cards, next } = selected.connections;
  const query = new URLSearchParams({ org: slug }).toString();
  const home = "/orgs/" + encodeURIComponent(slug);
  const rows = cards.map(card => {
    const permissions = "/mcp-permissions?" + new URLSearchParams({ org: slug, target: card.target });
    const type = card.task ? "Ticketed task" : card.firstReads ? "First reads" : "OAuth";
    return `<li><div><strong><bdi>${esc(card.name)}</bdi></strong>
      <small>${type} · ID ending ${esc(card.suffix)}${card.listed ? "" : " · Registration inactive"}</small></div>
      <div class="account-choices">${card.listed ? `<a href="${esc(limitsUrl(slug, card.target))}">Current access</a>
        <a href="${esc(permissions)}">Edit permissions</a>` : ""}
      ${disconnectButton(slug, card.target, card.suffix)}</div></li>`;
  }).join("");
  const address = mcpAddress(slug, origin);
  const install = panel({
    id: "server", label: "Your MCP server",
    bodyHtml: `<div class="ui-pad account-server">
      <label class="ui-field" for="server-url">Streamable HTTP with OAuth
        <input type="text" readonly class="ui-input" id="server-url" value="${esc(address)}">
      </label>
      <p>Use this address in your assistant or prepare a package for your client. Confirm the workspace and requested actions before you allow access.</p>
      <div class="account-choices">${primaryLink("Choose assistant", workspaceLink(slug, "install"))}
        <a href="${esc(workspaceLink(slug, "tools"))}">Prepare a read list</a>
        <a href="${esc(home)}/apps">Manage apps</a></div>
    </div>`,
  });
  const connections = panel({
    id: "saved-connections", label: "Your authorizations",
    bodyHtml: rows
      ? `<div class="ui-pad"><p>These are saved OAuth approvals, including any that expired or were blocked. Verify the client’s name and registration before making a change.</p></div>
        <ul class="account-grants">${rows}</ul>`
      : emptyState("No saved OAuth approvals in this workspace. Install a client and sign in through it to review a request."),
    footHtml: `<a href="${esc(connectionsUrl(slug))}">${next ? "All authorizations" : "Review disconnections"}</a>`,
  });
  const controls = [
    ["Choose permissions", "Set tools, inputs and time limits for a connection.", "/mcp-permissions?" + query],
    ["Review approvals", "Open requests waiting for a decision.", home + "/approvals"],
    ["Set up fixed reads", "Choose a personal key for a short, specific list of reads.", "/mcp-keys/reads?" + query],
    ["Manage access keys", "Review or revoke separate keys.", "/mcp-keys"],
    ...(selected.manager ? [
      ["Client rules", "Check which registrations your workspace permits.", "/mcp-clients?" + query],
      ["Audit log", "Review changes to assistant permissions.", home + "/audit?kind=mcp"],
    ] : []),
  ] as string[][];
  return page(title, view({
    title, back, answer: workspace + " · " + slug, stack: true,
    actionHtml: primaryLink("Open workspace", workspaceLink(slug)),
    bodyHtml: install + connections + panel({
      id: "access", label: "Access controls",
      bodyHtml: `<nav aria-label="Manage assistant access" class="account-spaces">${controls.map(([label, note, href]) =>
        `<a href="${esc(href!)}"><span>${esc(label!)}<small>${esc(note!)}</small></span><span aria-hidden="true">→</span></a>`).join("")}</nav>`,
    }) + (orgs.length > 1 ? chooser : ""),
  }), 200, review);
}
