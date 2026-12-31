import { esc } from "./pages.js";

// Compact outline icons for the no-script navigation.
const icons = {
  overview: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-5v-7h-4v7H5a2 2 0 0 1-2-2Z"/>',
  team: '<circle cx="9" cy="8" r="3.4"/><path d="M2 20v-1a7 5 0 0 1 14 0v1m0-15a3.5 3.5 0 0 1 0 7m2 2a5 5 0 0 1 4 5v1"/>',
  key: '<circle cx="7.5" cy="15.5" r="5"/><path d="m11 12 9-9m-3 3 3 3m-6 0 2 2"/>',
  person: '<path d="M4 21c0-9 16-9 16 0"/><circle cx="12" cy="7.5" r="4"/>',
  shield: '<path d="M12 2 4 5v6c0 5 3 8 8 11 5-3 8-6 8-11V5Z"/><path d="m9 12 2 2 4-5"/>',
  products: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  agents: '<path d="M12 2q0 10 10 10-10 0-10 10 0-10-10-10Q12 12 12 2ZM4 2v4M2 4h4"/>',
  approvals: '<path d="m8 12 3 3 6-7"/><circle cx="12" cy="12" r="9.5"/>',
  activity: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  close: '<path d="M5 5l14 14M5 19 19 5"/>',
  exit: '<path d="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5m6-14 5 5-5 5M9 12h12"/>',
};
function icon(key: keyof typeof icons) {
  return `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
}
export function link(key: keyof typeof icons, href: string, label: string, selected = false) {
  return `<a href="${esc(href)}"${selected ? ' aria-current="page"' : ""}>${icon(key)}${esc(label)}</a>`;
}

export function navigation(current = "", owner = false, signOut = false, org?: string, name?: string) {
  const item = (key: keyof typeof icons, href: string, title: string) =>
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
