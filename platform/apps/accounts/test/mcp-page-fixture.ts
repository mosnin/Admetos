import { MCP_STATELESS_VERSION } from "@admetos/contracts";
import type { Env, org } from "./helpers.js";

export function registerDirectory(
  env: Env, acme: Awaited<ReturnType<typeof org>>, counts: number[],
  visible: (index: number, count: number) => number = (_, count) => count, suffix = "",
) {
  const install = env.sqlite.prepare(`insert into "appInstallation"
    ("id","organizationId","appId","scopes","status","installedBy","createdAt","updatedAt","tools","mcpGrant")
    values (?,?,?,?,'active',?,?,?,?,?)`);
  const register = env.sqlite.prepare(`insert into "oauthClient"
    ("id","clientId","softwareId","applicationType","redirectUris","name","metadata","scopes","disabled")
    values (?,?,?,'web','[]',?,?,?,0)`);
  const scopes = JSON.stringify(["context:read"]);
  for (const [i, count] of counts.entries()) {
    const id = "notes-" + String(i).padStart(String(counts.length - 1).length, "0");
    const url = "https://" + id + ".example.org/mcp";
    const at = Date.now();
    const tools = Array.from({ length: count }, (_, pos) => ({
      name: "get_" + pos, access: { scopes: ["context:read"], principals: [pos < visible(i, count) ? "person" : "agent"] },
      effect: "read", output: "untrusted",
    }));
    const meta = { admetos: { appId: id, firstParty: true, mcpUrl: url,
      mcpProtocolVersion: MCP_STATELESS_VERSION, mcpTools: tools } };
    register.run("cl-row-" + i, "cl-" + i, id, "Notes " + i, JSON.stringify(meta) + suffix, scopes);
    install.run("ins-" + i, acme.id, id, scopes, acme.owner.id, at, at, JSON.stringify(tools),
      JSON.stringify({ agents: [], protocolVersion: MCP_STATELESS_VERSION, url, v: 1 }));
  }
}
