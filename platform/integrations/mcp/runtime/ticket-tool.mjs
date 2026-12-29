// Trusted server only. Send the result directly to an approved xAI
// Responses request. The returned object contains the authorization key.
const endpoint = "__ADMETOS_URL__";
const names = "__TICKET_NAMES__";
export const discovery = Object.freeze(names.slice(0, 2));

export function admetosTool(allowed = discovery) {
  if (!endpoint.startsWith("https://") || !Array.isArray(names)) throw Error("Build the ticketed client first.");
  const chosen = Array.isArray(allowed) ? [...allowed] : [];
  if (!chosen.length || chosen.length > names.length ||
      new Set(chosen).size !== chosen.length || !chosen.every(name => names.includes(name))) {
    throw Error("Choose distinct guarded Admetos tools only.");
  }
  const key = process.env.ADMETOS_ACCESS_KEY;
  if (!/^amk_[A-Za-z0-9]{40}$/.test(key ?? "")) throw Error("Provide a personal ticket key through the approved secret manager.");
  return {
    type: "mcp", server_label: "admetos_tickets", server_url: endpoint,
    allowed_tools: chosen, authorization: "Bearer " + key,
  };
}
