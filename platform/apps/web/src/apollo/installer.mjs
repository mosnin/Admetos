// The product and the offline operator console use the same reviewed templates,
// host manifests, digest validation and deterministic ZIP renderer.
import JSZip from "jszip";
import { renderClients } from "../../../../integrations/mcp/render.mjs";
import { artifact } from "../../../../integrations/mcp/console/archive.mjs";
import icon from "../../../../integrations/mcp/assets/icon.png?inline";

const source = import.meta.glob([
  "../../../../integrations/mcp/{PLUGIN.md,INSTALL.md,TERMS.txt}",
  "../../../../integrations/mcp/agents/{TICKET-PLUGIN.md,TICKET-INSTALL.md,admetos-ticket-reads/SKILL.md}",
  "../../../../integrations/mcp/{skills,products}/*/SKILL.md",
  "../../../../integrations/mcp/runtime/*.mjs",
], { query: "?raw", import: "default", eager: true });
const files = Object.fromEntries(Object.entries(source).map(([path, value]) =>
  ["./" + path.split("/integrations/mcp/")[1], value]));
files["./assets/icon.png"] = icon.split(",")[1];

export async function buildPackage({ workspace, client, profile, product, base, issuer }) {
  const { bytes, digest, filename } = await artifact(JSZip, files, {
    workspace, profile, product, base, issuer, surface: "core",
  }, client);
  return { blob: new Blob([bytes], { type: "application/zip" }), digest, filename };
}

// Read the same text a person will receive, including host-specific keys and
// the exact guide selection. Never interpret Markdown, HTML or commands.
export async function inspectPackage({ workspace, profile, product, base, issuer }) {
  return renderClients({ workspace, profile, product, base, issuer, surface: "core" }, path => {
    if (!Object.hasOwn(files, path)) throw Error("Missing package file");
    return path.endsWith(".png") ? Uint8Array.from(atob(files[path]), c => c.charCodeAt(0)) : files[path];
  });
}
