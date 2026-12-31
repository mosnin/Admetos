/** The login hint selects a membership. The workspace also checks the returned
 * identity before it lets the person prepare a client for that destination. */
export function workspaceLink(slug: string, tab: "home" | "apps" | "install" | "tasks" | "tools" | "access" = "home", app?: string) {
  const selection = app ? { app } : undefined;
  const returnTo = tab === "home" ? "/" : tab === "apps"
    ? "/apps" + (selection ? "?" + new URLSearchParams(selection) : "")
    : "/mcp?" + new URLSearchParams({ workspace: slug, view: tab, ...selection });
  return "https://app.admetos.org/auth/login?" + new URLSearchParams({ org: slug, return_to: returnTo });
}
