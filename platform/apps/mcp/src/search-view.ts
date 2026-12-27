import { record } from "@admetos/sdk/mcp-wire";
import type { Tool } from "./catalog.js";
import artifact from "./search-view.json";

export const VIEW_MODES = ["off", "supported", "compatible", "chatgpt"] as const;
export type SearchView = typeof VIEW_MODES[number];
const mimeType = "text/html;profile=mcp-app";
const mime = "io.modelcontextprotocol/ui";

/** Prefer per-request extension negotiation. The gateway has no session
 * in which to remember initialize capabilities. An explicit compatibility
 * option permits static hints on that earlier protocol only. */
export function offersView(mode: SearchView, modern: boolean, meta: unknown): boolean {
  if (mode === "off") return false;
  if (!modern) return mode === "compatible" || mode === "chatgpt";
  const capabilities = record(meta) && meta["io.modelcontextprotocol/clientCapabilities"];
  const ext = record(capabilities) && capabilities.extensions;
  const ui = record(ext) && ext[mime];
  return record(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(mimeType);
}

/** No tools for the iframe. The ordinary host can still present and call
 * these tools under the usual checks. Only the gateway may attach its
 * fixed display to search. Never modify a shared cached declaration. */
export function modelOnly(tool: Tool, search = false): Tool {
  const ui = { visibility: ["model"], ...(search ? { resourceUri: artifact.uri } : {}) };
  return { ...tool, _meta: { ...(record(tool._meta) ? tool._meta : {}), ui } };
}

export function searchResource(mode: SearchView, origin: string, params: Record<string, unknown>) {
  if (mode === "off" || params.uri !== artifact.uri) return;
  if (Object.keys(params).some(k => k !== "_meta" && k !== "uri")) {
    return { error: { code: -32602, message: "Invalid params" } };
  }
  // This is static code. Do not interpolate a workspace, host-provided
  // URI, product, search query, cookie, actor, token or tool output.
  const ui = {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
    ...(mode === "chatgpt" ? { domain: origin } : {}),
  };
  return { result: { contents: [{ uri: artifact.uri, mimeType, text: artifact.text, _meta: { ui } }] } };
}
