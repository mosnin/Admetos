import { z } from "zod";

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
