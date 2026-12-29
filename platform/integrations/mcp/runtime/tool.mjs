// Pass this object to xAI's Responses API from a trusted server.
// It contains a live Authorization header. Never log or persist the object.
const endpoint = "__ADMETOS_URL__";
export const discovery = Object.freeze(["admetos_search", "admetos_describe"]);
const supported = new Set([...discovery, "admetos_read", "admetos_read_group", "admetos_change", "admetos_object", "admetos_related", "admetos_brief",
  "admetos_fitness", "admetos_call", "admetos_approval", "admetos_undo"]);

export function admetosTool(allowed = discovery) {
  if (!endpoint.startsWith("https://")) throw new Error("Build the workspace package first.");
  if (!Array.isArray(allowed) || !allowed.length || !allowed.every((name) => supported.has(name))) {
    throw new Error("Use a nonempty explicit list of Admetos core tools.");
  }
  const key = process.env.ADMETOS_ACCESS_KEY;
  if (!/^amk_[A-Za-z0-9]{40}$/.test(key ?? "")) throw new Error("Set ADMETOS_ACCESS_KEY through a secret manager.");
  return {
    type: "mcp", server_label: "admetos", server_url: endpoint,
    allowed_tools: [...new Set(allowed)], authorization: "Bearer " + key,
  };
}
