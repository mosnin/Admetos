import { z } from "zod";
import { MCP_STATELESS_VERSION, ObjectDeclaration, ToolPolicyDeclaration } from "@admetos/contracts";

/** The access-token audience (RFC 8707 resource) of an app, by manifest id. */
export function appAudience(appId: string): string {
  return `urn:admetos:app:${appId}`;
}

/** What this provider keeps about an app beyond the OAuth client row. */
export const AppMetadata = z.object({
  appId: z.string(),
  firstParty: z.boolean(),
  backchannelLogoutUri: z.string().url().optional(),
  /** The manifest's `auth.agents.scopes`: what agent tokens for this app may carry (agents.ts). Absent: none are minted. */
  agentScopes: z.array(z.string()).optional(),
  /** The manifest's `mcp.url`: where the org's MCP gateway reaches the app's tools (mcp.ts, ADR 0012). */
  mcpUrl: z.string().url().optional(),
  mcpProtocolVersion: z.literal(MCP_STATELESS_VERSION).optional(),
  /** The manifest's `mcp.tools`: what each tool does, for the policy plane (ADR 0025). The gateway reads it from the catalog. */
  mcpTools: z.array(ToolPolicyDeclaration).optional(),
  /** The manifest's `objects`: the app's nouns in the shared model, and where each opens (resolve.ts). */
  objects: z.array(ObjectDeclaration).optional(),
  /** The manifest's `opens`: the files it can open from Drive, and where (resolve.ts `openersFor`, ADR 0053 decision 25). */
  opens: z.array(z.object({ label: z.string(), types: z.array(z.string()), url: z.string() })).optional(),
  /** The manifest's `events.subscribes` filters: the most an installation can grant it on the bus (installations.ts). */
  subscribes: z.array(z.string()).optional(),
});
export type AppMetadata = z.infer<typeof AppMetadata>;

const registeredApp = z.object({ admetos: AppMetadata });

/** Read the app metadata stored on an oauthClient row (JSON text or object). */
export function clientAppMetadata(raw: unknown): AppMetadata | undefined {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  const parsed = registeredApp.safeParse(value);
  return parsed.success ? parsed.data.admetos : undefined;
}
