import { esc } from "./pages.js";

export function link(_key: string, href: string, label: string, selected = false) {
  return `<a href="${esc(href)}"${selected ? ' aria-current="page"' : ""}>${esc(label)}</a>`;
}

export function navigation(current = "", owner = false, signOut = false, org?: string, name?: string) {
  const item = (key:string, href: string, title: string) =>
    link(key, org && ["products","agents","approvals","activity","key"].includes(key) ? href + "?org=" + encodeURIComponent(org) : href, title, key === current);
  return `<aside aria-label="Admetos">
      ${org ? `<a href="/dashboard/workspaces">${esc(name ?? (org.startsWith("p-") ? "Personal workspace" : org))}</a>` : ""}
      <nav role="navigation" aria-label="Main">
        ${item("overview",org ? "/dashboard?org=" + encodeURIComponent(org) : "/dashboard","Overview")}
        ${item("files", org ? "/auth/login?" + new URLSearchParams({ org, return_to: "/files" }) : "/dashboard/files", "Files")}
        ${item("products","/dashboard/products","Products")}
        ${item("team","/dashboard/workspaces","Workspaces")}
        ${item("agents","/dashboard/agents","Agents")}
        ${item("activity","/dashboard/activity","Activity")}
        ${item("approvals","/dashboard/approvals","Approvals")}
        ${item("key","/mcp-keys","AI clients")}
        ${item("person","/account","My account")}
        ${owner ? item("shield","/admin","Administration") : ""}
      </nav>
      ${signOut ? `<form class="ad-exit" method="post" action="/logout"><button>Sign out</button></form>` : ""}
  </aside>`;
}
