// Use only names emitted by renderClients. There is no upload, archive
// ingestion, remote asset lookup or user-defined filename on this path.
import { addLocalGuides } from "../private-guides.mjs";
import { checksum, renderClients, version } from "../render.mjs";

export const clients = new Map([
  ["kit", ["Complete kit", "All seven packages, installation notes, HTTP settings, the local bridge and the xAI adapter. Extract the kit before choosing a client."]],
  ["chatgpt", ["ChatGPT", "Upload the ZIP through an approved ChatGPT plugin workflow. Review dynamic registration, the callback and the requested permissions."]],
  ["claude", ["Claude Code", "Extract the folder and load it as a Claude Code plugin. For a Claude web or desktop connector, use the server address directly."]],
  ["cursor", ["Cursor", "Extract the plugin into a trusted location and review its MCP server and packaged skills in Cursor. Keep tool confirmation on."]],
  ["grok-build", ["Grok Build", "Install the extracted Cursor-layout plugin in the Agents Window. For xAI API integrations use the separate adapter in the complete kit."]],
  ["grok-cli", ["Grok Terminal", "Load the extracted Claude-compatible plugin in a trusted terminal plugin directory. Verify the packaged skills and OAuth server."]],
  ["gemini", ["Gemini CLI", "Extract the extension. From that directory run gemini extensions validate . and review it before running gemini extensions install ."]],
  ["portable", ["Agent Plugins 1.0", "Use both root manifests and the skills folder in a compatible host. For plain Streamable HTTP, supply the server address directly."]],
]);

export async function artifact(Zip, assets, options, client, privateSet) {
  if (!clients.has(client)) throw Error("Unknown client");
  const files = await renderClients(options, path => {
    if (!Object.hasOwn(assets, path)) throw Error("Missing template");
    return path.endsWith(".png") ? Uint8Array.from(atob(assets[path]), c => c.charCodeAt(0)) : assets[path];
  });
  await addLocalGuides(files, options, privateSet);
  const archive = new Zip();
  for (const key of [...files.keys()].sort()) {
    if (client !== "kit" && !key.startsWith(client + "/")) continue;
    const name = client === "kit" ? key : key.slice(client.length + 1);
    if (name.includes("\\") || name.split("/").some(p => !p || p === "." || p === "..")) throw Error("Invalid package path");
    archive.file(name, files.get(key), {
      date: new Date("2026-01-01T00:00:00Z"), createFolders: false, unixPermissions: 0o100644,
    });
  }
  const bytes = await archive.generateAsync({
    // Match the independent Python packer. No compressor-version drift.
    type: "uint8array", platform: "UNIX", compression: "STORE",
  });
  const digest = await checksum(bytes);
  const suffix = privateSet || options.product?.length ? "-guides-" + digest.slice(0, 12) : "";
  const name = options.profile === "ticketed" ? "admetos-tickets" : "admetos";
  return { bytes, digest, filename: `${name}-${client}-${options.workspace}-${options.surface}${suffix}-${version}.zip` };
}
