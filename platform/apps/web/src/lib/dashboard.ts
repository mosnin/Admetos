/** Full document links for the same-origin Accounts pages outside the React router. */
export const dashboardPilot = import.meta.env.BASE_URL === "/dashboard/";
export const switchWorkspaceUrl = "/auth/login?switch=1";
export const filesRoot = import.meta.env.BASE_URL + "files";
export function workspacePage(slug: string, page: "products" | "agents" | "activity" | "approvals") {
  return `/dashboard/${page}?org=${encodeURIComponent(slug)}`;
}
