import { z } from "zod";
import { AppManifest, FileProductActions, ObjectDeclaration, ToolPolicyDeclaration, TypeFilter } from "@admetos/contracts";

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
  /** The manifest's `mcp.tools`: what each tool does, for the policy plane (ADR 0025). The gateway reads it from the catalog. */
  mcpTools: z.array(ToolPolicyDeclaration).optional(),
  /** The manifest's `objects`: the app's nouns in the shared model, and where each opens (resolve.ts). */
  objects: z.array(ObjectDeclaration).optional(),
  /** The manifest's `opens`: the files it can open from Drive, and where (resolve.ts `openersFor`, ADR 0053 decision 25). */
  fileActions: FileProductActions.optional(),
  opens: AppManifest.shape.opens.unwrap().optional(),
  /** Endpoint-free receive filters. Kept separate so legacy installations
   * without a recorded filter list cannot pick up a new grant implicitly. */
  consumes: z.array(TypeFilter.max(200)).max(50).optional(),
  /** The manifest's `events.subscribes` filters, also read by older releases. */
  subscribes: z.array(z.string()).optional(),
});
export type AppMetadata = z.infer<typeof AppMetadata>;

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
  const parsed = z.object({ admetos: AppMetadata }).safeParse(value);
  return parsed.success ? parsed.data.admetos : undefined;
}
