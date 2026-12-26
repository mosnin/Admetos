import { findApp } from "./installations.js";
import type { Db } from "./org.js";
import { panel, primaryLink, row, rows } from "./ui.js";

// Use the stable public origin. The landing page works without an installed app.
// Never pass a workspace ID to a URL obtained from mutable product metadata.
const origin = "https://orbit-inky-alpha.vercel.app";
export const orbit = {
  id: "orbit", name: "Orbit", domain: new URL(origin).hostname,
  tagline: "Trace research decisions to the evidence.", category: "Workspaces",
};

export async function orbitLinks(db: Db, org: string, installed: boolean) {
  const app = installed ? await findApp(db, orbit.id) : undefined;
  const selected = app?.firstParty && app.mcpUrl === origin + "/mcp" &&
    app.scopes.includes("org:read") && app.scopes.includes("openid") &&
    /^[A-Za-z0-9_-]{1,128}$/.test(org);
  const enter = (next: string) => origin + "/api/auth/admetos/start?" +
    new URLSearchParams({ org_hint: org, next });
  const launch = selected ? primaryLink("Open research", enter("/research")) : "";
  const map = row({
    title: "Product map",
    href: selected ? enter("/research?view=capabilities") : origin + "/platform",
    metaHtml: [selected ? "Check workflows and access in this workspace." : "Explore workflows and the checks behind each decision."],
  });
  const agents = selected ? row({
    title: "Research agents", href: enter("/research?view=agents"),
    metaHtml: ["Check connection details and permissions in Orbit."],
  }) : "";
  const docs = row({ title: "Research guide", href: "https://docs.admetos.si/orbit/start" });
  return { launch, panel: panel({ id: "research", label: "Research", bodyHtml: rows(map + agents + docs) }) };
}
