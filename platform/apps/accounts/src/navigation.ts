import { esc } from "./pages.js";

type SymbolName = "overview" | "team" | "key" | "person" | "shield" | "files" | "products" | "agents" |
  "approvals" | "activity" | "menu" | "close" | "exit";

function icon(key: SymbolName) {
  return `<span aria-hidden="true" class="ad-symbol" data-symbol="${key}"></span>`;
}
export function link(key: SymbolName, href: string, label: string, selected = false) {
  return `<a href="${esc(href)}"${selected ? ' aria-current="page"' : ""}>${icon(key)}${esc(label)}</a>`;
}

export function navigation(current = "", owner = false, signOut = false, org?: string, name?: string) {
  const item = (key: SymbolName, href: string, title: string) =>
    link(key, org && ["products","agents","approvals","activity","key"].includes(key) ? href + "?org=" + encodeURIComponent(org) : href, title, key === current);
  const brand = '<a class="ad-logo" href="/dashboard"><img src="/brand-mark-96.png" width="28" height="28" alt="">Admetos</a>';
  return `<aside class="ad-rail" aria-label="Admetos">
    <div class="ad-mobile"><button type="button" popovertarget="ad-menu" aria-label="Open sidebar">${icon("menu")} Menu</button><a class="ad-logo" href="/dashboard"><img src="/brand-mark-96.png" width="22" height="22" alt="">Admetos</a></div>
    <div class="ad-menu" id="ad-menu">
      <div class="ad-top">${brand}<button type="button" popovertarget="ad-menu" popovertargetaction="hide" aria-label="Close sidebar">${icon("close")}</button></div>
      ${org ? `<a class="ad-space" href="/dashboard/workspaces">${icon("team")}<span>${esc(name ?? (org.startsWith("p-") ? "Personal workspace" : org))}</span><span aria-hidden="true">⌄</span></a>` : ""}
      <div role="navigation" aria-label="Main">
        <span>Workspace</span>
        ${item("overview",org ? "/dashboard?org=" + encodeURIComponent(org) : "/dashboard","Overview")}
        ${item("files", org ? "/auth/login?" + new URLSearchParams({ org, return_to: "/files" }) : "/dashboard/files", "Files")}
        ${item("products","/dashboard/products","Products")}
        ${item("team","/dashboard/workspaces","Workspaces")}
        <span>Operations</span>
        ${item("agents","/dashboard/agents","Agents")}
        ${item("activity","/dashboard/activity","Activity")}
        ${item("approvals","/dashboard/approvals","Approvals")}
        <span>Manage</span>
        ${item("key","/mcp-keys","AI clients")}
        ${item("person","/account","My account")}
        ${owner ? item("shield","/admin","Administration") : ""}
      </div>
      ${signOut ? `<form class="ad-exit" method="post" action="/logout"><button>${icon("exit")}Sign out</button></form>` : ""}
    </div>
  </aside>`;
}
