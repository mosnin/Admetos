import { ISSUER } from "./links";

// Accounts owns these documents even when the web app is mounted on the same host.
export const dashboardPilot = import.meta.env.BASE_URL === "/dashboard/";
export const identity = dashboardPilot ? "" : ISSUER;
export const switchWorkspaceUrl = "/auth/login?switch=1";
export function workspacePage(slug: string, page: "products" | "agents" | "activity" | "approvals" | "overview") {
  return `${identity}/dashboard/${page}?org=${encodeURIComponent(slug)}`;
}
export const clientPage = (slug:string) => identity + "/mcp-keys?org=" + encodeURIComponent(slug);
export const productPage = (slug:string, id:string) =>
  `${identity}/dashboard/products/${encodeURIComponent(id)}?org=${encodeURIComponent(slug)}`;
