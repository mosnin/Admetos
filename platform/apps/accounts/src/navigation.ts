import { esc } from "./pages.js";

// SVG parts from Ingot UI’s icon registry, adapted to server rendering.
const icons = {
  overview: '<path d="M3.75 10.25 L12 3.75 L20.25 10.25 V18.25 Q20.25 20.25 18.25 20.25 H5.75 Q3.75 20.25 3.75 18.25 Z"/><path d="M9.75 20.25 V15.75 Q9.75 13.75 12 13.75 Q14.25 13.75 14.25 15.75 V20.25"/>',
  team: '<path d="M12 3.75 L20.25 8 L12 12.25 L3.75 8 Z"/><path d="M3.75 12 L12 16.25 L20.25 12"/><path d="M3.75 16 L12 20.25 L20.25 16"/>',
  key: '<path d="M8.25 7.75 L3.75 12 L8.25 16.25"/><path d="M15.75 7.75 L20.25 12 L15.75 16.25"/><path d="M13.25 4.75 L10.75 19.25"/>',
  person: '<circle cx="12" cy="8" r="3.75" /><path d="M4.75 20.25 Q4.75 14.25 12 14.25 Q19.25 14.25 19.25 20.25 Z"/>',
  shield: '<rect x="4.75" y="10.25" width="14.5" height="10" rx="2" /><path d="M12 14.25 V16.25"/><path d="M8 10.25 V7.75 A4 4 0 0 1 16 7.75 V10.25"/>',
  files: '<path d="M3 7a3 3 0 0 1 3-3h4l3 3h5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3ZM3 10h18"/>',
  products: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  agents: '<path d="M12 7V3m-2 0h4M3 12H1m22 0h-2"/><rect x="3" y="7" width="18" height="13" rx="4"/><path d="M9 12v3m6-3v3"/>',
  approvals: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="m7 12 3.5 3.5L17 9"/>',
  activity: '<path d="M2 13h5l3-10 4 18 3-8h5"/>',
  menu: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M10 4v16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  exit: '<path d="M10 3H4v18h6 M9 12h12l-5-5 M21 12l-5 5"/>',
};
function icon(key: keyof typeof icons) {
  return `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
}
export function link(key: keyof typeof icons, href: string, label: string, selected = false) {
  return `<a href="${esc(href)}"${selected ? ' aria-current="page"' : ""}>${icon(key)}${esc(label)}</a>`;
}

export const navigationStyle = '<link rel="stylesheet" href="/assets/navigation.css">';
export function navigation(current = "", owner = false, signOut = false, org?: string) {
  const item = (key: keyof typeof icons, href: string, title: string) =>
    link(key, org && ["products","agents","approvals","activity"].includes(key) ? href + "?org=" + encodeURIComponent(org) : href, title, key === current);
  const brand = '<a class="ad-logo" href="/dashboard"><img src="/brand-mark-96.png" width="28" height="28" alt="">Admetos</a>';
  return `<aside class="ad-rail" aria-label="Admetos">
    <div class="ad-mobile"><button type="button" popovertarget="ad-menu" aria-label="Open sidebar">${icon("menu")} Menu</button><a class="ad-logo" href="/dashboard">Admetos</a></div>
    <div class="ad-menu" id="ad-menu">
      <div class="ad-top">${brand}<button type="button" popovertarget="ad-menu" popovertargetaction="hide" aria-label="Close sidebar">${icon("close")}</button></div>
      <div role="navigation" aria-label="Main">
        <span>Workspace</span>
        ${item("overview","/dashboard","Overview")}
        ${item("files","/dashboard/files","Files")}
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
