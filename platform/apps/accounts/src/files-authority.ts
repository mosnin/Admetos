import { AGENT_AUTHORITY_APP, DRIVE_APP_SCOPE, type FilesAuthorityQuery, type FilesAuthorityReply } from "@admetos/contracts";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS, type AgentPrincipal } from "./agents.js";
import { activeInstallation, findApp } from "./installations.js";
import { findOrgClaim, isPersonal, type Db } from "./org.js";

/** Live, store-only authority for user tokens, installed products, upload
 * publication and file rooms. An app never supplies the identity to check. */
export async function filesPrincipal(db: Db, input: FilesAuthorityQuery): Promise<FilesAuthorityReply> {
  if (!input.org || !input.id) return null;
  const org = await db.findOne<{ metadata?: unknown }>({ model: "organization", where: [{ field: "id", value: input.org }] });
  if (!org) return null;
  const personal = isPersonal(org.metadata);
  if (input.kind === "person") {
    const member = await findOrgClaim(db, input.org, input.id);
    if (!member || (member.role !== "admin" && member.role !== "owner" && member.role !== "member")) return null;
    if (input.session !== undefined) {
      const session = await db.findOne<{ userId: string; expiresAt: Date | string }>({
        model: "session",
        where: [{ field: "id", value: input.session }],
      });
      if (session?.userId !== input.id || !(new Date(session.expiresAt).getTime() > Date.now())) return null;
    }
    return { kind: "person", role: member.role, personal };
  }
  if (input.kind === "agent") {
    const agent = await db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: input.id }] });
    if (!agent || agent.status !== AGENT_STATUS.active || agent.organizationId !== input.org || agent.appId !== AGENT_AUTHORITY_APP) return null;
    const authority = await activeInstallation(db, input.org, AGENT_AUTHORITY_APP);
    if (!authority?.scopes.includes(AGENT_AUTHORITY_SCOPE)) return null;
    return { kind: "agent" };
  }
  if (input.kind === "app") {
    const [app, installation] = await Promise.all([findApp(db, input.id), activeInstallation(db, input.org, input.id)]);
    if (
      !app ||
      (input.client !== undefined && app.clientId !== input.client) ||
      !app.scopes.includes(DRIVE_APP_SCOPE) ||
      !installation?.scopes.includes(DRIVE_APP_SCOPE)
    )
      return null;
    return { kind: "app", personal };
  }
  return null;
}
