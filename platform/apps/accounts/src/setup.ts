import { sql } from "kysely";
import type { DBAdapter } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { jwtVerify, type JWTVerifyGetKey } from "jose";
import {
  ACCOUNTS_AUDIENCE,
  AGENT_AUTHORITY_APP,
  OrgClaim,
  WorkspaceSetup,
  WorkspaceSetupInput,
  agentColorFor,
  colorOrb,
  mcpAddress,
  orbColor,
  parseScopes,
  toolsDigest,
  type AiClient,
} from "@admetos/contracts";
import { agentColor, bindAgent, setAgentColor, type AgentPrincipal } from "./agents.js";
import { findApp, findOrg, install, listInstallations } from "./installations.js";
import type { Sql } from "./limits.js";
import { INVITATION_TTL_SECONDS, invitationMail, type Mailer } from "./mailer.js";
import { isManager, pendingInvitations, type InvitationRow, type Role } from "./members.js";
import { findOrgClaim, isPersonal } from "./org.js";
import type { Security } from "./security.js";

/**
 * Workspace setup over JSON (ADR 0051): the Admetos app's first-run flow,
 * read and saved by the person through the app's Worker with a token at
 * `ACCOUNTS_AUDIENCE`. Every part reuses what the console pages do: the
 * workspace's name, installations (`install`), the agent registry
 * (`bindAgent`), invitations (the invitation row, mail and audit the members
 * page writes), and the agent's colour (`setAgentColor`, migration 0017).
 * Setup itself keeps only what nothing else holds: which agent it made, the
 * chosen AI client and whether it finished (migration 0015).
 *
 * A save is idempotent per (workspace, key): the key is claimed before any
 * work, the answer is stored with it, and a repeat returns that answer. The
 * same key with a different input is a conflict. If a save fails half way the
 * claim is released; a retry renames, installs and invites again (each is
 * idempotent) and never makes a second agent, because the agent is recorded
 * the moment it is made.
 */

export type Db = Pick<DBAdapter, "findOne" | "findMany" | "create" | "update">;

export interface SetupDeps {
  db: Db;
  security: Security;
  mailer: Mailer;
  issuer: string;
  mcpOrigin: string;
}

export type SetupOrg = { id: string; slug: string; name: string; metadata?: unknown };

/** Why a setup call is refused, with the status it answers. */
export class SetupRefused extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 503,
    readonly code: string,
    description: string,
  ) {
    super(description);
  }
}

export interface SetupCaller {
  userId: string;
  name: string;
  role: Role;
  org: SetupOrg;
  scopes: string[];
  webClientId?: string;
}

/**
 * Who a bearer token at `ACCOUNTS_AUDIENCE` speaks for in `orgParam`, checked
 * against today's state: a person (never an agent or an app) with `org:read`, still a member
 * of exactly the workspace the token names, and the path names that same
 * workspace. Another workspace's id or slug is refused, whatever the person's
 * standing there.
 */
export async function setupCaller(db: Db, bearer: string | undefined, jwks: JWTVerifyGetKey, issuer: string, orgParam: string): Promise<SetupCaller> {
  if (!bearer) throw new SetupRefused(401, "invalid_token", "send an access token for the accounts audience");
  let payload;
  try {
    ({ payload } = await jwtVerify(bearer, jwks, { issuer, audience: ACCOUNTS_AUDIENCE, typ: "at+jwt", algorithms: ["ES256"] }));
  } catch {
    throw new SetupRefused(401, "invalid_token", "the token is not a valid accounts token");
  }
  if (payload.agent !== undefined || typeof payload.sub !== "string" || payload.sub.startsWith("agent:")) throw new SetupRefused(403, "forbidden", "setup is a person's");
  const claimed = OrgClaim.safeParse(payload.org);
  if (!claimed.success) throw new SetupRefused(403, "forbidden", "the token names no workspace");
  const org = await findOrg(db, orgParam);
  // The same answer whether the workspace does not exist or is not the token's.
  if (!org || org.id !== claimed.data.id) throw new SetupRefused(403, "forbidden", "the token is for another workspace");
  const live = await findOrgClaim(db, org.id, payload.sub);
  if (!live || !["owner", "admin", "member"].includes(live.role)) throw new SetupRefused(403, "forbidden", "not a member of that workspace");
  const user = await db.findOne<{ id: string; name?: string | null; email: string }>({ model: "user", where: [{ field: "id", value: payload.sub }] });
  if (!user) throw new SetupRefused(403, "forbidden", "not a member of that workspace");
  const scopes = parseScopes(typeof payload.scope === "string" ? payload.scope : "");
  if (!scopes.includes("org:read")) throw new SetupRefused(403, "insufficient_scope", "the token does not carry org:read");
  return { userId: user.id, name: user.name || user.email, role: live.role as Role, org, scopes,
    ...(typeof payload.client_id === "string" && payload.act === undefined ? { webClientId: payload.client_id } : {}),
  };
}

interface SetupRow {
  agentId: string | null;
  client: string | null;
  doneAt: number | null;
}

async function setupRow(db: Sql, orgId: string): Promise<SetupRow | undefined> {
  const { rows } = await sql<SetupRow>`select "agentId", "client", "doneAt" from "workspaceSetup" where "organizationId" = ${orgId}`.execute(db);
  return rows[0];
}

/** What setup knows about the workspace, read from the records themselves. */
export async function readSetup(deps: Pick<SetupDeps, "db" | "security" | "mcpOrigin">, org: SetupOrg): Promise<WorkspaceSetup> {
  const row = await setupRow(deps.security.db, org.id);
  const products = (await listInstallations(deps.db, org.id)).map((i) => i.appId).sort();
  const principal = row?.agentId ? await deps.db.findOne<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "agentId", value: row.agentId }] }) : null;
  const agents = await deps.db.findMany<AgentPrincipal>({ model: "agentPrincipal", where: [{ field: "organizationId", value: org.id }] });
  // A workspace in use before setup existed (an app installed, an agent made) does not start setup again.
  const done = row ? row.doneAt != null : products.length > 0 || agents.length > 0;
  const color = principal ? (await agentColor(deps.security.db, principal.agentId)).color : null;
  return WorkspaceSetup.parse({
    done,
    workspaceName: org.name,
    products,
    agent: principal && principal.organizationId === org.id ? { id: principal.agentId, name: principal.name, orb: colorOrb(agentColorFor(principal.agentId, color)) ?? 0 } : null,
    client: (row?.client as AiClient | null) ?? null,
    invited: (await pendingInvitations(deps.db, org.id)).length,
    mcpUrl: mcpAddress(org.slug, deps.mcpOrigin),
  });
}

const INVITES_PER_HOUR = 20;

/** Apply setup's answers as `caller`, once per `key`. */
export async function saveSetup(deps: SetupDeps, caller: SetupCaller, raw: unknown, key: string): Promise<{ state: WorkspaceSetup }> {
  const { state } = await commitSetup(deps, caller, raw, key);
  return { state };
}

// Keep the idempotent setup response identical. Only the invocation that
// inserts the intent and persists its result can present a first-run reveal.
// This bit is never included in a cached reply or the general setup API.
export async function commitSetup(deps: SetupDeps, caller: SetupCaller, raw: unknown, key: string): Promise<{ state: WorkspaceSetup; fresh: boolean }> {
  if (!isManager(caller.role)) throw new SetupRefused(403, "forbidden", "only owners and admins set up a workspace");
  const parsed = WorkspaceSetupInput.safeParse(raw);
  if (!parsed.success) throw new SetupRefused(400, "invalid_request", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  const input = parsed.data;
  const { db, security } = deps;
  const orgId = caller.org.id;
  const hash = await sha256(JSON.stringify({ ...input, products: [...new Set(input.products)].sort(), invites: [...new Set(input.invites)].sort() }));

  const seen = await intent(security.db, orgId, key);
  if (seen) return { ...replay(seen, hash), fresh: false };

  // Refusals that depend only on the input and the workspace come before any work.
  if (input.invites.length && isPersonal(caller.org.metadata)) throw new SetupRefused(400, "personal_workspace", "a personal workspace has no invitations");
  const apps = [];
  for (const id of new Set(input.products)) {
    const app = await findApp(db, id);
    // An app this deployment does not know is not offered here; a third-party app is installed on /install, where its scopes are shown.
    if (!app) continue;
    if (!app.firstParty) throw new SetupRefused(400, "invalid_request", `${id} is installed from its own page`);
    apps.push(app);
  }

  // Claim the key: one insert, so two concurrent saves with it cannot both do the work.
  const { numAffectedRows } = await sql`
    insert into "workspaceSetupIntent" ("organizationId", "key", "inputHash", "response", "createdAt")
    values (${orgId}, ${key}, ${hash}, '', ${Date.now()}) on conflict do nothing`.execute(security.db);
  if (!numAffectedRows) {
    const other = await intent(security.db, orgId, key);
    if (other) return { ...replay(other, hash), fresh: false };
    throw new SetupRefused(409, "conflict", "Retry the setup request");
  }
  try {
    const org = await apply(deps, caller, input, apps);
    const state = await readSetup(deps, org);
    const out = { state };
    await sql`update "workspaceSetupIntent" set "response" = ${JSON.stringify(out)} where "organizationId" = ${orgId} and "key" = ${key}`.execute(security.db);
    return { ...out, fresh: true };
  } catch (err) {
    await sql`delete from "workspaceSetupIntent" where "organizationId" = ${orgId} and "key" = ${key}`.execute(security.db);
    throw err;
  }
}

async function apply(deps: SetupDeps, caller: SetupCaller, input: WorkspaceSetupInput & { invites: string[] }, apps: { appId: string; scopes: string[]; subscribes: string[]; mcpTools?: Parameters<typeof install>[1]["tools"] }[]): Promise<SetupOrg> {
  const { db, security } = deps;
  const by = caller.userId;
  let org = caller.org;
  const audit = (e: Omit<Parameters<Security["audit"]["record"]>[0], "actorType" | "actorId" | "organizationId">) =>
    security.audit.record({ actorType: "user", actorId: by, organizationId: org.id, ip: null, ...e });

  const name = input.workspaceName as string;
  if (name !== org.name) {
    await db.update({ model: "organization", where: [{ field: "id", value: org.id }], update: { name } });
    await audit({ action: "organization.renamed", target: org.id });
    org = { ...org, name };
  }

  for (const app of apps) {
    const before = (await listInstallations(db, org.id)).some((i) => i.appId === app.appId);
    if (before) continue;
    const installed = await install(db, { orgId: org.id, appId: app.appId, declared: app.scopes, subscribes: app.subscribes, tools: app.mcpTools ?? [], by });
    await audit({
      action: "installation.created",
      target: app.appId,
      detail: { installationId: installed.id, scopes: installed.scopes.join(" "), events: (installed.subscribes ?? []).join(" "), tools: await toolsDigest(installed.tools ?? []) },
    });
  }

  let row = await setupRow(security.db, org.id);
  if (!row) {
    await sql`insert into "workspaceSetup" ("organizationId") values (${org.id}) on conflict do nothing`.execute(security.db);
    row = { agentId: null, client: null, doneAt: null };
  }
  let agentId = row.agentId;
  if (input.agent && !agentId) {
    // Govern vouches for agents (ADR 0011); setup reserves the first one's id in this workspace, under Govern, the way Govern's first token would.
    agentId = `agt_${generateRandomString(26, "a-z", "0-9")}`;
    await bindAgent(db, { orgId: org.id, agentId, name: input.agent.name as string, appId: AGENT_AUTHORITY_APP });
    await sql`update "workspaceSetup" set "agentId" = ${agentId} where "organizationId" = ${org.id}`.execute(security.db);
    await audit({ action: "agent.created", target: agentId, detail: { by: "setup" } });
  }
  // The colour chosen with it, once: a retry after a failure gives it, a later save does not repaint an agent recoloured since.
  if (input.agent && agentId && (await agentColor(security.db, agentId)).version === 0) {
    await setAgentColor(db, security, org, { agentId, color: orbColor(input.agent.orb), by });
  }

  for (const email of new Set(input.invites)) await invite(deps, caller, org, email);

  await sql`update "workspaceSetup" set "client" = ${input.client}, "doneAt" = ${Date.now()} where "organizationId" = ${org.id}`.execute(security.db);
  await audit({ action: "workspace.setup", target: org.id, detail: { products: apps.map((a) => a.appId).join(" "), client: input.client ?? "" } });
  return org;
}

/**
 * One invitation as a member, as the members page sends it: an existing
 * member is left alone, a pending invitation to the address is refreshed
 * rather than doubled, and one nobody could be told about is withdrawn.
 */
async function invite(deps: SetupDeps, caller: SetupCaller, org: SetupOrg, email: string): Promise<void> {
  const { db, security } = deps;
  const user = await db.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
  if (user && (await findOrgClaim(db, org.id, user.id))) return;
  if (!(await security.limits.take(`invite:${caller.userId}`, INVITES_PER_HOUR, 3600))) throw new SetupRefused(429, "rate_limited", "too many invitations; try again later");
  const expiresAt = new Date(Date.now() + INVITATION_TTL_SECONDS * 1000);
  const pending = (await db.findMany<InvitationRow>({ model: "invitation", where: [{ field: "organizationId", value: org.id }, { field: "email", value: email }, { field: "status", value: "pending" }] }))[0];
  const inv = pending
    ? (await db.update<InvitationRow>({ model: "invitation", where: [{ field: "id", value: pending.id }], update: { expiresAt } }))!
    : await db.create<Record<string, unknown>, InvitationRow>({ model: "invitation", data: { organizationId: org.id, email, role: "member", status: "pending", expiresAt, createdAt: new Date(), inviterId: caller.userId } });
  try {
    await deps.mailer.send(invitationMail(email, org.name, caller.name, `${deps.issuer}/invite/${encodeURIComponent(inv.id)}`));
  } catch {
    if (!pending) await db.update({ model: "invitation", where: [{ field: "id", value: inv.id }], update: { status: "canceled" } });
    throw new SetupRefused(503, "unavailable", "the invitation could not be sent");
  }
  await security.audit.record({ action: "member.invited", actorType: "user", actorId: caller.userId, organizationId: org.id, target: inv.id, ip: null, detail: { role: "member" } });
}

async function intent(db: Sql, orgId: string, key: string): Promise<{ inputHash: string; response: string } | undefined> {
  const { rows } = await sql<{ inputHash: string; response: string }>`
    select "inputHash", "response" from "workspaceSetupIntent" where "organizationId" = ${orgId} and "key" = ${key}`.execute(db);
  return rows[0];
}

function replay(seen: { inputHash: string; response: string }, hash: string): { state: WorkspaceSetup } {
  if (seen.inputHash !== hash) throw new SetupRefused(409, "conflict", "that key was used for different answers");
  if (!seen.response) throw new SetupRefused(409, "conflict", "a save with that key is still running");
  return JSON.parse(seen.response) as { state: WorkspaceSetup };
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

