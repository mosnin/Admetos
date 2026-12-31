import { findApp } from "./installations.js";
import type { Db } from "./org.js";
import { panel, primaryLink, row, rows } from "./ui.js";

// Only a registered installation matching Sulphur's first-party origin
// may receive a workspace hint. Never derive the destination from a grant.
const origin = "https://sulphur.admetos.org";
export const sulphur = {
  id: "sulphur", name: "Sulphur", category: "Applications", domain: null,
  tagline: "Design on a shared canvas, manage design systems and assign work to people and agents.",
};

export async function sulphurLinks(db: Db, org: string, installed: boolean) {
  const app = installed ? await findApp(db, sulphur.id) : undefined;
  if (!app?.firstParty || app.mcpUrl !== origin + "/mcp" ||
      !["openid", "profile", "email", "org:read"].every(scope => app.scopes.includes(scope)) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(org)) return undefined;
  const enter = (returnTo: string) => origin + "/api/auth/login?" +
    new URLSearchParams({ org_hint: org, returnTo });
  const destinations = [
    ["/projects", "Projects", "Open a project, create a canvas or review a brief."],
    ["/apollo", "Apollo library", "Try Bencho interactions and build a design system."],
    ["/work", "Work", "Assign, review and follow design tasks."],
    ["/settings?section=skills", "Agent skills", "Connect a client with workspace permissions."],
    ["/blueprint", "Product map", "Find workflows and check which integrations are available."],
    ["/sulphur/", "Sulphur guide", "Read the design and agent guides for this release."],
  ] as const;
  return {
    launch: primaryLink("Open Sulphur", enter("/studio")),
    panel: panel({
      id: "design", label: "Design workspace",
      bodyHtml: rows(destinations.map(([path, title, summary]) =>
        row({ title, href: enter(path), metaHtml: [summary] })).join("")),
    }),
  };
}
