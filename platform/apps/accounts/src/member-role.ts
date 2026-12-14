import { jwtVerify, type JWTVerifyGetKey } from "jose";
import { ACCOUNTS_AUDIENCE, APP_ROLE, MEMBER_ROLE_READERS, OrgClaim, parseScopes, type MemberRoleView } from "@admetos/contracts";
import type { AuditLog } from "./audit.js";
import type { AppMetadata } from "./apps.js";
import type { Limiter } from "./limits.js";
import { activeInstallation, findOrg } from "./installations.js";
import { findOrgClaim, type Db } from "./org.js";
import { memberRoleLimit } from "./security.js";
import { SetupRefused } from "./setup.js";

/**
 * A member's role, answered to a machine (ADR 0076 decision 14).
 *
 * An org's resident hears only the people who may manage it, and decides that when it reads their
 * message, so the agent layer asks Accounts then: `GET /v1/orgs/:org/members/:user/role`. Nothing
 * else in Accounts answers a machine about a person, so this is narrow on purpose:
 *
 * - The token is a machine token (client credentials: `org.role` `app`, `sub` the client id, no
 *   `act`) at Accounts' own audience with `org:read`, issued to an app in `MEMBER_ROLE_READERS`.
 *   A person's or an agent's token is refused: they have the members page.
 * - The workspace is the token's, and the app is still installed there now: removing the
 *   installation stops the next read, not the next token. The app's client is looked up again
 *   too, and must still exist, be enabled, be first party and be the app the token names.
 * - Reads are counted per app and workspace (`memberRoleLimit`), so one installed app cannot
 *   flood the workspace's audit log; past the limit the answer is 429 and nothing is read.
 * - The answer is one role or null. Null covers "not a member" and "no such account" alike.
 * - Every read is in the workspace's audit log (`member.role_read`), naming the app and the person.
 */

export interface MemberRoleCaller {
  app: string;
  clientId: string;
  org: { id: string; slug: string; name: string };
}

const refuse = (status: ConstructorParameters<typeof SetupRefused>[0], code: string, message: string) => new SetupRefused(status, code, message);

/** The machine behind the bearer, or a refusal. */
export async function memberRoleCaller(
  db: Db,
  bearer: string | undefined,
  jwks: JWTVerifyGetKey,
  issuer: string,
  orgParam: string,
  clientApp: (clientId: string) => Promise<{ metadata: AppMetadata } | undefined>,
): Promise<MemberRoleCaller> {
  if (!bearer) throw refuse(401, "invalid_token", "send an access token for the accounts audience");
  let payload;
  try {
    ({ payload } = await jwtVerify(bearer, jwks, { issuer, audience: ACCOUNTS_AUDIENCE, typ: "at+jwt", algorithms: ["ES256"] }));
  } catch {
    throw refuse(401, "invalid_token", "the token is not a valid accounts token");
  }
  const claimed = OrgClaim.safeParse(payload.org);
  const app = typeof payload.app === "string" ? payload.app : "";
  const clientId = typeof payload.client_id === "string" ? payload.client_id : "";
  const machine = claimed.success && claimed.data.role === APP_ROLE && payload.agent === undefined && payload.act === undefined && clientId !== "" && payload.sub === clientId;
  if (!machine) throw refuse(403, "forbidden", "a member's role is read with an app's machine token");
  if (!(MEMBER_ROLE_READERS as readonly string[]).includes(app)) throw refuse(403, "forbidden", "this app does not read members' roles");
  if (!parseScopes(typeof payload.scope === "string" ? payload.scope : "").includes("org:read")) throw refuse(403, "insufficient_scope", "the token does not carry org:read");
  // The token outlives a change to its client for five minutes; the client as it is now decides.
  const client = await clientApp(clientId);
  if (!client || client.metadata.appId !== app || !client.metadata.firstParty) throw refuse(403, "forbidden", "this app does not read members' roles");
  const org = await findOrg(db, orgParam);
  // The same answer whether the workspace does not exist or is not the token's.
  if (!org || org.id !== claimed.data.id) throw refuse(403, "forbidden", "the token is for another workspace");
  if (!(await activeInstallation(db, org.id, app))) throw refuse(403, "forbidden", "the app is not installed in that workspace");
  return { app, clientId, org: { id: org.id, slug: org.slug, name: org.name } };
}

/** The person's role in the caller's workspace, or null, and the audit row that says it was read. */
export async function readMemberRole(db: Db, security: { audit: AuditLog; limits: Limiter }, caller: MemberRoleCaller, userId: string): Promise<MemberRoleView> {
  if (!userId || userId.length > 128) throw refuse(400, "invalid_request", "name one account");
  const limit = memberRoleLimit(caller.app, caller.org.id);
  if (!(await security.limits.take(limit.key, limit.max, limit.windowSeconds))) throw refuse(429, "rate_limited", "too many role reads; try again later");
  const claim = await findOrgClaim(db, caller.org.id, userId);
  const role = claim && (claim.role === "owner" || claim.role === "admin" || claim.role === "member") ? claim.role : null;
  await security.audit.record({
    action: "member.role_read",
    actorType: "app",
    actorId: caller.app,
    organizationId: caller.org.id,
    userId: role ? userId : null,
    target: userId,
    detail: { role },
  });
  return { role };
}
