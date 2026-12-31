import type { FilesAuthorityQuery } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";

/** Intersect a signed actor with live authority. Preserve scoped permissions
 * and never add power to a token that predates a promotion. No cross-tenant
 * guest may be checked against membership in an inviting workspace. */
export async function currentActor(d: Drive, p: Principal, proof?: { client?: string; session?: string }): Promise<Principal | null> {
  if (p.kind === "person" && p.guest) return null;
  if (!d.filePrincipal) return p; // In-process adapters without Accounts
  const org = p.orgId;
  const query: FilesAuthorityQuery =
    p.kind === "person"
      ? { kind: "person", org, id: p.userId, ...(proof?.session ? { session: proof.session } : {}) }
      : p.kind === "agent"
        ? { kind: "agent", org, id: p.agentId }
        : { kind: "app", org, id: p.appId, ...(proof?.client ? { client: proof.client } : {}) };
  const current = await d.filePrincipal(query).catch(() => {
    throw new DriveError("unavailable", "Accounts could not confirm access. Try again.");
  });
  if (!current) return null;
  if (p.kind === "person" && current.kind === "person") {
    const level = { owner: 3, admin: 2, member: 1 };
    if (!level[current.role]) return null;
    return { ...p, role: level[current.role] < level[p.role] ? current.role : p.role, personal: current.personal };
  }
  if (p.kind === "app" && current.kind === "app") return { ...p, personal: current.personal };
  return p.kind === "agent" && current.kind === "agent" ? p : null;
}
