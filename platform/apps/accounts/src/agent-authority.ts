import type { Scope } from "@admetos/contracts";

/** Shared by principal management, grant preflight and the live issuer.
 * This module has no dependency on the OAuth provider or permission store. */
export const AGENT_STATUS = { active: "active", revoked: "revoked" } as const;
export type AgentStatus = (typeof AGENT_STATUS)[keyof typeof AGENT_STATUS];
export const AGENT_AUTHORITY_SCOPE: Scope = "agents:act";
