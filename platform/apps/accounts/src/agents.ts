import { sql } from "kysely";
import { APIError } from "better-auth/api";
import type { DBAdapter } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthExtensionGrantHandler } from "@better-auth/oauth-provider";
import {
  ACCOUNTS_EVENT_TYPES,
  AGENT_AUTHORITY_APP,
  AGENT_ROLE,
  AGENT_TOKEN_TTL_SECONDS,
  AgentId,
  MCP_AUDIENCE,
  MCP_AGENT_READ_AUDIENCE,
  MCP_AGENT_READ_TOKEN_BYTES,
  OrgClaim,
  accountsUrn,
  agentSubject,
  parseScopes,
  type AgentColor,
  type AgentColorState,
  type Scope,
} from "@admetos/contracts";
import type { Sql } from "./limits.js";
import { appAudience, clientAppMetadata } from "./apps.js";
import type { Security } from "./security.js";
import { AGENT_AUTHORITY_SCOPE, AGENT_STATUS, type AgentStatus } from "./agent-authority.js";
import { agentReadReference } from "./mcp-agent-spend.js";
import { prepareAgentReads } from "./mcp-agent-reads.js";
import { activeInstallation, findApp, findOrg, installationEntries, installedAgentScopes } from "./installations.js";

/**
 * Agent tokens (ADR 0011): Govern, the one agent authority, asks for a
 * short-lived token for an agent it vouches for, for one app, in one org. The
 * token is signed with this issuer's key, so apps trust one JWKS.
 *
 * The request is an extension grant on /oauth2/token (`AGENT_TOKEN_GRANT`):
 *
 *   grant_type, org (id or slug), agent_id, agent_name, resource (one app audience)[, scope]
 *
 * The provider authenticates the client first (secret, not disabled, allowed
 * this grant), so an unauthenticated caller learns nothing about orgs or
 * agents. Then, in order:
 *
 * 1. The client is Govern's confidential, first-party web client.
 * 2. Govern is installed in the org, and the installation granted `agents:act`.
 * 3. The audience is one app that declares agent scopes and is installed in
 *    the org. Scopes are its agent scopes ∩ what its installation granted,
 *    narrowed by `scope`. Or it is the org's MCP gateway (`MCP_AUDIENCE`,
 *    ADR 0012), with the union of that over the installed apps; the gateway
 *    exchanges it per app, where this rule is applied again (mcp.ts).
 * 4. The agent id is bound to this org and not revoked (`agentPrincipal`).
 *    The first token binds it; an agent id never moves to another org.
 *
 * Govern only asks for agents that are active in Govern at that moment; that
 * is where suspension and deletion take effect, at once. Issued tokens expire
 * on their own (AGENT_TOKEN_TTL_SECONDS).
 */

export { AGENT_AUTHORITY_SCOPE, AGENT_STATUS, type AgentStatus } from "./agent-authority.js";

export interface AgentPrincipal {
  id: string;
  agentId: string;
  organizationId: string;
  name: string;
  status: AgentStatus;
  /** The authority that vouched for it, by manifest id. */
  appId: string;
  createdAt: Date;
  updatedAt: Date;
}

type Store = Pick<DBAdapter, "findOne" | "findMany" | "create" | "update">;

/**
 * Bind an agent id to an org on first use, keep its display name current, and
 * refuse one bound to another org or revoked.
 */
export async function bindAgent(db: Store, input: { orgId: string; agentId: string; name: string; appId: string }): Promise<AgentPrincipal> {
  const now = new Date();
  const row = await db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: input.agentId }] });
  if (!row) {
    const data = { agentId: input.agentId, organizationId: input.orgId, name: input.name, status: AGENT_STATUS.active, appId: input.appId, createdAt: now, updatedAt: now };
    return db.create<typeof data, AgentPrincipal>({ model: "agentPrincipal", data });
  }
  if (row.organizationId !== input.orgId) throw grantError("invalid_grant", "the agent belongs to another organization");
  if (row.status !== AGENT_STATUS.active) throw grantError("invalid_grant", "the agent is revoked");
  if (row.name !== input.name) {
    await db.update({ model: "agentPrincipal", where: [{ field: "id", value: row.id }], update: { name: input.name, updatedAt: now } });
  }
  return { ...row, name: input.name };
}

/** The agents bound to an org, by name: who can act in it besides its people and apps. */
export async function listOrgAgents(db: Pick<DBAdapter, "findMany">, orgId: string): Promise<{ agentId: string; name: string; revoked: boolean }[]> {
  const rows = await db.findMany<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "organizationId", value: orgId }] });
  return rows.map((r) => ({ agentId: r.agentId, name: r.name, revoked: r.status !== AGENT_STATUS.active })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Operator kill switch: no new agent tokens for this agent id, in any org,
 * until reactivated. With `record`, the change is audited in the agent's
 * workspace and a revocation is published there (`agent.revoked`), so apps
 * that cached the agent stop it too.
 */
export async function setAgentStatus(
  db: Store,
  agentId: string,
  status: AgentStatus,
  record?: { security: Security; by: string },
): Promise<boolean> {
  const row = await db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: agentId }] });
  if (!row) return false;
  await db.update({ model: "agentPrincipal", where: [{ field: "id", value: row.id }], update: { status, updatedAt: new Date() } });
  if (record && row.status !== status) {
    const org = await findOrg(db, row.organizationId);
    const revoked = status === "revoked";
    if (org && revoked) {
      await record.security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.agentRevoked, accountsUrn("agent", agentId), { org: org.id, agentId, by: record.by });
    }
    await record.security.audit.record({
      action: revoked ? "agent.revoked" : "agent.reactivated",
      actorType: "operator",
      actorId: record.by,
      organizationId: row.organizationId,
      target: agentId,
    });
  }
  return true;
}

/** The colour chosen for an agent and its version; version 0 and null when none ever was. */
export async function agentColor(db: Sql, agentId: string): Promise<{ color: AgentColor | null; version: number }> {
  const { rows } = await sql<{ color: AgentColor | null; version: number }>`select "color", "version" from "agentColor" where "agentId" = ${agentId}`.execute(db);
  return rows[0] ?? { color: null, version: 0 };
}

/** Why a colour change is refused. */
export class AgentColorRefused extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code: string,
  ) {
    super(code);
  }
}

/**
 * Give an agent in `org` a colour, or clear it (null: the agent wears the one
 * its id gives). Accounts is the one record of it: a change bumps the version,
 * is audited, and publishes `agent.updated` (the outbox also hands it to
 * messaging, messaging.ts), so every surface that draws the agent wears the
 * same one. Asking for the colour it already has changes nothing and
 * publishes nothing. The caller has checked the person may (owner or admin).
 */
export async function setAgentColor(
  db: Pick<DBAdapter, "findOne">,
  security: Security,
  org: { id: string; slug: string; name: string },
  input: { agentId: string; color: AgentColor | null; by: string },
): Promise<AgentColorState> {
  const row = await db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: input.agentId }] });
  if (!row || row.organizationId !== org.id) throw new AgentColorRefused(404, "not_found");
  if (row.status !== AGENT_STATUS.active) throw new AgentColorRefused(409, "agent_revoked");
  const now = Date.now();
  // One statement: two concurrent changes each get their own version, and the same colour twice writes nothing.
  const { rows } = await sql<{ version: number }>`
    insert into "agentColor" ("agentId", "organizationId", "color", "version", "updatedAt") values (${input.agentId}, ${org.id}, ${input.color}, 1, ${now})
    on conflict ("agentId") do update set "color" = excluded."color", "version" = "agentColor"."version" + 1, "updatedAt" = excluded."updatedAt"
    where "agentColor"."color" is not excluded."color"
    returning "version"`.execute(security.db);
  const changed = rows[0];
  if (!changed) return { agentId: input.agentId, ...(await agentColor(security.db, input.agentId)) };
  await security.outbox.enqueue(
    org,
    ACCOUNTS_EVENT_TYPES.agentUpdated,
    accountsUrn("agent", input.agentId),
    { org: org.id, agentId: input.agentId, color: input.color, version: changed.version, by: input.by },
    { id: `acc_look_${input.agentId}_${changed.version}` },
  );
  await security.audit.record({ action: "agent.updated", actorType: "user", actorId: input.by, organizationId: org.id, ip: null, target: input.agentId, detail: { color: input.color ?? "" } });
  return { agentId: input.agentId, color: input.color, version: changed.version };
}

const APP_AUDIENCE_PREFIX = appAudience("");

export function agentTokenGrant(jwtOptions: JwtOptions, security: Security): OAuthExtensionGrantHandler {
  return async ({ ctx, provider }) => {
    const { client } = await provider.authenticateClient();
    const meta = clientAppMetadata(client.metadata);
    if (client.tokenEndpointAuthMethod === "none" || !meta || meta.appId !== AGENT_AUTHORITY_APP || !meta.firstParty) {
      throw grantError("unauthorized_client", "only the agent authority may ask for agent tokens");
    }
    const db = ctx.context.adapter;
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const str = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");

    const named = str("org");
    if (!named) throw grantError("invalid_request", "name the organization with the org parameter");
    const org = await findOrg(db, named);
    const authority = org ? await activeInstallation(db, org.id, AGENT_AUTHORITY_APP) : undefined;
    if (!org || !authority || !(authority.scopes as string[]).includes(AGENT_AUTHORITY_SCOPE)) {
      throw grantError("invalid_grant", `${AGENT_AUTHORITY_APP} is not installed with ${AGENT_AUTHORITY_SCOPE} in that organization`);
    }

    const agentId = AgentId.safeParse(str("agent_id"));
    const name = str("agent_name").trim();
    if (!agentId.success) throw grantError("invalid_request", "agent_id is not an agent id");
    if (!name || name.length > 200) throw grantError("invalid_request", "agent_name is required, at most 200 characters");

    const resource = body.resource;
    const claim = OrgClaim.parse({ id: org.id, slug: org.slug, name: org.name, role: AGENT_ROLE });
    if (typeof resource !== "string") throw grantError("invalid_target", "name one resource");
    const exact = resource === MCP_AGENT_READ_AUDIENCE;
    if (!exact && Object.keys(body).some(k => k.startsWith("admetos_"))) {
      throw grantError("invalid_request", "an agent read grant requires its own resource");
    }
    const audit = {
      action: "agent.mcp_reads" as const, actorType: "app" as const, actorId: meta.appId,
      organizationId: org.id, target: agentId.data,
    };
    const record = async (detail?: Record<string, number | boolean | string>) => {
      try {
        await security.audit.recordBatch([{ ...audit, outcome: detail ? "success" : "failure", detail }]);
      } catch {
        throw new APIError("SERVICE_UNAVAILABLE", {
          error: "temporarily_unavailable", error_description: "The agent read request could not be recorded.",
        });
      }
    };
    const refused = async () => {
      await record();
      return grantError("invalid_grant", "the requested agent reads are unavailable");
    };
    const run = exact && ctx.request?.headers.get("content-type")?.toLowerCase().startsWith("application/x-www-form-urlencoded")
      ? await prepareAgentReads(security.db, body, claim, client.clientId, { id: agentId.data, name })
      : undefined;
    if (exact && !run) throw await refused();
    let allowed: Scope[];
    if (run) {
      allowed = run.scopes;
    } else if (resource === MCP_AUDIENCE) {
      // The org's MCP gateway (ADR 0012): what any installed app grants agents. The gateway exchanges per app, checked again there.
      allowed = await agentScopesInOrg(db, org.id);
    } else {
      if (!resource.startsWith(APP_AUDIENCE_PREFIX)) {
        throw grantError("invalid_target", "name one app audience, or the MCP gateway's, as the resource");
      }
      const target = await findApp(db, resource.slice(APP_AUDIENCE_PREFIX.length));
      if (!target?.agentScopes?.length) throw grantError("invalid_target", "that app accepts no agent tokens");
      const installed = await activeInstallation(db, org.id, target.appId);
      if (!installed) throw grantError("invalid_target", "that app is not installed in the organization");
      allowed = installedAgentScopes(installed, target);
    }
    const asked = "scope" in body ? parseScopes(str("scope")) : allowed;
    const scopes = asked.filter((s) => allowed.includes(s));
    if (!scopes.length) throw grantError("invalid_scope", "no requested scope is one this app grants agents in the organization");

    const principal = await bindAgent(db, { orgId: org.id, agentId: agentId.data, name, appId: meta.appId });
    const iat = Math.floor(Date.now() / 1000);
    const exp = run?.expires ?? iat + AGENT_TOKEN_TTL_SECONDS;
    if (exp <= iat) throw await refused();
    const jti = generateRandomString(32, "a-z", "A-Z", "0-9");
    const accessToken = await signJWT(ctx, {
      options: jwtOptions,
      header: { typ: "at+jwt" },
      payload: {
        iss: jwtOptions.jwt?.issuer,
        sub: agentSubject(principal.agentId),
        aud: resource,
        iat,
        exp,
        jti,
        client_id: client.clientId,
        app: meta.appId,
        scope: scopes.join(" "),
        org: claim,
        agent: { id: principal.agentId, name: principal.name },
        ...(run && { admetos_agent_reads: run.reads }),
      },
    });
    if (run) {
      if (accessToken.length > MCP_AGENT_READ_TOKEN_BYTES || exp <= Math.floor(Date.now() / 1000)) throw await refused();
      await record({ apps: run.reads.apps.length, reads: run.count, fixed: !!run.reads.inputs, seconds: exp - iat,
        ...(run.reads.inputs?.issueTogether && { issueTogether: true }),
        ...(run.reads.oncePerTool && { oncePerTool: true, agentReadRef: await agentReadReference(jwtOptions.jwt?.issuer, jti) }) });
    }
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: exp - iat,
      expires_at: exp,
      scope: scopes.join(" "),
      refresh_token: undefined,
      id_token: undefined,
    };
  };
}

/** The union, over the org's installed apps, of each app's agent scopes ∩ what its installation granted. */
async function agentScopesInOrg(db: Pick<DBAdapter, "findOne" | "findMany">, orgId: string): Promise<Scope[]> {
  const out = new Set<Scope>();
  for await (const { installation, app } of installationEntries(db, orgId)) {
    if (!app) continue;
    for (const s of installedAgentScopes(installation, app)) out.add(s);
  }
  return [...out];
}

function grantError(error: string, description: string): APIError {
  return new APIError("BAD_REQUEST", { error, error_description: description });
}
