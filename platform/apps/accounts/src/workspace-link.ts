/** The login hint selects a membership. The workspace also checks the returned
 * identity before it lets the person prepare a client for that destination. */
export function workspaceLink(slug: string, tab: "home" | "install" | "tools" | "access" = "home") {
  const returnTo = tab === "home" ? "/" : "/mcp?" + new URLSearchParams({ workspace: slug, view: tab });
  return "https://app.admetos.org/auth/login?" + new URLSearchParams({ org: slug, return_to: returnTo });
}
