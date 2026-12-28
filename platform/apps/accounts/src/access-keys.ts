import { APIError } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthExtensionGrantHandler } from "@better-auth/oauth-provider";
import { sql } from "kysely";
import {
  MCP_ACCESS_KEY_CLIENT,
  MCP_ACCESS_KEY_LENGTH,
  MCP_ACCESS_KEY_MAX_DAYS,
  MCP_ACCESS_KEY_PREFIX,
  MCP_ACCESS_KEY_SCOPES,
  MCP_ACCESS_KEY_TOKEN_TTL_SECONDS,
  MCP_AUDIENCE,
  MCP_GATEWAY_APP,
  isMcpAccessKey,
} from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import type { AuditLog } from "./audit.js";
import { findOrgClaim, type Db } from "./org.js";
import type { Sql } from "./limits.js";
import { currentMembershipVersion } from "./security.js";
import { teamsOfMember } from "./teams.js";

/**
 * MCP access keys (ADR 0059). Some MCP clients cannot sign in: Grok's remote
 * MCP tool takes a server URL and an `authorization` value, nothing else. A
 * gateway token lives 15 minutes, so pasting one is useless. A person mints a
 * key instead, for one workspace, with the scopes and the expiry they pick
 * (90 days at most) and a name.
 *
 * Only the key's SHA-256 is stored; the key is shown once. On every request
 * the gateway trades the key here (`accessKeyGrant`) for an ordinary gateway
 * token of at most five minutes, so the key never reaches an app, and every
 * use is checked now and audited. A key stops at once when it is revoked,
 * when it expires, when the person is no longer a member of the workspace, and
 * when the membership's version moves past the one it was minted at (a role
 * or team change, a removal and return): the person mints a new one.
 */

export interface AccessKey {
  id: string;
  organizationId: string;
  name: string;
  scopes: string[];
  hint: string;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

interface KeyRow {
  id: string;
  userId: string;
  organizationId: string;
  name: string;
  scopes: string;
  keyHash: string;
  hint: string;
  membershipVersion: number | null;
  createdAt: number;
  expiresAt: number;
  revokedAt: number | null;
  lastUsedAt: number | null;
}

/** Why a mint was refused, in words for the person who asked. */
export class AccessKeyRefused extends Error {}

export const ACCESS_KEY_NAME_MAX = 60;
/** Live and past keys a person may hold at once; revoked and expired ones count until they are cleaned up. */
export const ACCESS_KEYS_PER_PERSON = 25;

/** Scopes whose use is paid from the workspace wallet: only ever chosen one by one, under Custom, and never preset. */
export const ACCESS_KEY_SPEND_SCOPES: readonly string[] = ["wallet:charge", "cards:pay", "research:read", "research:run", "catalog:call"];

const READ_SCOPES = MCP_ACCESS_KEY_SCOPES.filter((s) => s.endsWith(":read") && !ACCESS_KEY_SPEND_SCOPES.includes(s));

/** The one choice the form asks (ADR 0059): two presets, or Custom for the full list. */
export const ACCESS_KEY_PRESETS = {
  read: READ_SCOPES,
  readwrite: [...READ_SCOPES, "context:write", "drive:write", "events:publish", "messaging:send"],
} as const satisfies Record<string, readonly string[]>;
export type AccessKeyPreset = keyof typeof ACCESS_KEY_PRESETS | "custom";

/** The scopes a submitted form asks for: a preset's, or under Custom (or no preset, as before presets) the boxes ticked. */
export function scopesForPreset(preset: string | undefined, ticked: readonly string[]): string[] {
  if (preset === "read" || preset === "readwrite") return [...ACCESS_KEY_PRESETS[preset]];
  return [...ticked];
}
const DAY_MS = 86_400_000;

async function sha256Hex(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toKey(r: KeyRow): AccessKey {
  return {
    id: r.id,
    organizationId: r.organizationId,
    name: r.name,
    scopes: JSON.parse(r.scopes) as string[],
    hint: r.hint,
    createdAt: Number(r.createdAt),
    expiresAt: Number(r.expiresAt),
    revokedAt: r.revokedAt === null ? null : Number(r.revokedAt),
    lastUsedAt: r.lastUsedAt === null ? null : Number(r.lastUsedAt),
  };
}

/** A key's state for a list: live, expired or revoked. */
export function keyState(key: AccessKey, now = Date.now()): "live" | "expired" | "revoked" {
  if (key.revokedAt !== null) return "revoked";
  return key.expiresAt <= now ? "expired" : "live";
}

/**
 * Mint a key for one of the person's workspaces. Returns the key itself once;
 * only its hash is kept.
 */
export async function mintAccessKey(
  db: Sql,
  adapter: Db,
  audit: AuditLog,
  input: { userId: string; organizationId: string; name: string; scopes: string[]; days: number; ip?: string | null },
  now = Date.now(),
): Promise<{ key: string; record: AccessKey }> {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new AccessKeyRefused("Give the key a name.");
  if (name.length > ACCESS_KEY_NAME_MAX) throw new AccessKeyRefused(`Keep the name to ${ACCESS_KEY_NAME_MAX} characters.`);
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > MCP_ACCESS_KEY_MAX_DAYS) {
    throw new AccessKeyRefused(`Choose an expiry from 1 to ${MCP_ACCESS_KEY_MAX_DAYS} days.`);
  }
  const scopes = [...new Set(input.scopes)];
  if (!scopes.length) throw new AccessKeyRefused("Choose at least one permission.");
  if (!scopes.every((s) => (MCP_ACCESS_KEY_SCOPES as string[]).includes(s))) throw new AccessKeyRefused("That permission cannot be given to a key.");
  if (!(await findOrgClaim(adapter, input.organizationId, input.userId))) throw new AccessKeyRefused("You are not a member of that workspace.");
  const { rows: count } = await sql<{ n: number }>`select count(*) as "n" from "mcpAccessKey" where "userId" = ${input.userId}`.execute(db);
  if (Number(count[0]?.n ?? 0) >= ACCESS_KEYS_PER_PERSON) throw new AccessKeyRefused(`You have ${ACCESS_KEYS_PER_PERSON} keys. Delete one you no longer use first.`);

  const key = `${MCP_ACCESS_KEY_PREFIX}${generateRandomString(MCP_ACCESS_KEY_LENGTH, "a-z", "A-Z", "0-9")}`;
  const version = await currentMembershipVersion(db, input.organizationId, input.userId);
  const row: KeyRow = {
    id: `mak_${generateRandomString(24, "a-z", "0-9")}`,
    userId: input.userId,
    organizationId: input.organizationId,
    name,
    scopes: JSON.stringify(scopes),
    keyHash: await sha256Hex(key),
    hint: key.slice(-4),
    membershipVersion: version ?? null,
    createdAt: now,
    expiresAt: now + input.days * DAY_MS,
    revokedAt: null,
    lastUsedAt: null,
  };
  await sql`
    insert into "mcpAccessKey" ("id", "userId", "organizationId", "name", "scopes", "keyHash", "hint", "membershipVersion", "createdAt", "expiresAt", "revokedAt", "lastUsedAt")
    values (${row.id}, ${row.userId}, ${row.organizationId}, ${row.name}, ${row.scopes}, ${row.keyHash}, ${row.hint}, ${row.membershipVersion}, ${row.createdAt}, ${row.expiresAt}, ${null}, ${null})`.execute(db);
  await audit.record({
    action: "mcp_key.created",
    actorType: "user",
    actorId: input.userId,
    organizationId: input.organizationId,
    userId: input.userId,
    target: row.id,
    ip: input.ip ?? null,
    detail: { scopes: scopes.join(" "), days: input.days },
  });
  return { key, record: toKey(row) };
}

/** The person's keys, newest first, in every workspace. */
export async function listAccessKeys(db: Sql, userId: string): Promise<AccessKey[]> {
  const { rows } = await sql<KeyRow>`select * from "mcpAccessKey" where "userId" = ${userId} order by "createdAt" desc, "id"`.execute(db);
  return rows.map(toKey);
}

/** Revoke one of the person's keys; a second revoke changes nothing. Whether it was theirs. */
export async function revokeAccessKey(db: Sql, audit: AuditLog, userId: string, id: string, ip?: string | null, now = Date.now()): Promise<boolean> {
  const { rows } = await sql<KeyRow>`select * from "mcpAccessKey" where "id" = ${id} and "userId" = ${userId}`.execute(db);
  const row = rows[0];
  if (!row) return false;
  if (row.revokedAt !== null) return true;
  await sql`update "mcpAccessKey" set "revokedAt" = ${now} where "id" = ${id} and "revokedAt" is null`.execute(db);
  await audit.record({ action: "mcp_key.revoked", actorType: "user", actorId: userId, organizationId: row.organizationId, userId, target: id, ip: ip ?? null });
  return true;
}

/** Delete a revoked or expired key from the person's list. A live key is revoked first. */
export async function deleteAccessKey(db: Sql, audit: AuditLog, userId: string, id: string, ip?: string | null, now = Date.now()): Promise<boolean> {
  if (!(await revokeAccessKey(db, audit, userId, id, ip, now))) return false;
  await sql`delete from "mcpAccessKey" where "id" = ${id} and "userId" = ${userId}`.execute(db);
  return true;
}

/**
 * Why a key cannot be used now, or undefined: revoked, expired, the person no
 * longer a member, or the membership changed since it was minted.
 */
async function unusable(db: Sql, adapter: Db, row: KeyRow, now: number): Promise<string | undefined> {
  if (row.revokedAt !== null) return "the key was revoked";
  if (Number(row.expiresAt) <= now) return "the key has expired";
  if (!(await findOrgClaim(adapter, row.organizationId, row.userId))) return "the person is no longer a member of the workspace";
  const version = await currentMembershipVersion(db, row.organizationId, row.userId);
  if ((version ?? null) !== (row.membershipVersion === null ? null : Number(row.membershipVersion))) return "the membership changed since the key was minted";
  const user = await adapter.findOne<{ emailVerified?: boolean | number | null }>({ model: "user", where: [{ field: "id", value: row.userId }] });
  if (!user || !user.emailVerified) return "unknown user or unverified email address";
  return undefined;
}

/**
 * Whether a gateway token traded for a key still stands: the key it names is
 * usable now, for the same person and workspace. `resolveSubject` asks this, so
 * revoking a key stops a token already traded at its next exchange.
 */
export type AccessKeyCheck = (keyId: string, userId: string, orgId: string) => Promise<string | undefined>;

export function accessKeyCheck(db: Sql, adapter: () => Promise<Db>, now: () => number = Date.now): AccessKeyCheck {
  return async (keyId, userId, orgId) => {
    const { rows } = await sql<KeyRow>`select * from "mcpAccessKey" where "id" = ${keyId}`.execute(db);
    const row = rows[0];
    if (!row || row.userId !== userId || row.organizationId !== orgId) return "unknown access key";
    return unusable(db, await adapter(), row, now());
  };
}

function grantError(error: string, description: string): APIError {
  return new APIError("BAD_REQUEST", { error, error_description: description });
}

/**
 * The gateway's client trades a key for a gateway token:
 *
 *   grant_type=urn:admetos:params:oauth:grant-type:mcp-access-key&access_key=amk_…
 *
 * Every attempt with a key that exists is audited in its workspace, used or
 * refused. The token is shaped as a person's gateway token, with `client_id`
 * `MCP_ACCESS_KEY_CLIENT` and the key's id in `key`, the key's scopes, and
 * five minutes at most, never past the key.
 */
export function accessKeyGrant(jwtOptions: JwtOptions, db: Sql, audit: AuditLog, now: () => number = Date.now): OAuthExtensionGrantHandler {
  return async ({ ctx, provider }) => {
    const { client } = await provider.authenticateClient();
    const meta = clientAppMetadata(client.metadata);
    if (client.tokenEndpointAuthMethod === "none" || !meta || meta.appId !== MCP_GATEWAY_APP || !meta.firstParty) {
      throw grantError("unauthorized_client", "only the MCP gateway may trade access keys");
    }
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const key = typeof body.access_key === "string" ? body.access_key : "";
    if (!isMcpAccessKey(key)) throw grantError("invalid_grant", "not an access key");
    const { rows } = await sql<KeyRow>`select * from "mcpAccessKey" where "keyHash" = ${await sha256Hex(key)}`.execute(db);
    const row = rows[0];
    if (!row) throw grantError("invalid_grant", "unknown access key");
    const t = now();
    const adapter = ctx.context.adapter as unknown as Db;
    const why = await unusable(db, adapter, row, t);
    const ip = ctx.request?.headers.get("cf-connecting-ip") ?? null;
    if (why) {
      await audit.record({ action: "mcp_key.refused", actorType: "user", actorId: row.userId, organizationId: row.organizationId, userId: row.userId, target: row.id, outcome: "failure", ip, detail: { reason: why } });
      throw grantError("invalid_grant", why);
    }
    const member = await findOrgClaim(adapter, row.organizationId, row.userId);
    if (!member) throw grantError("invalid_grant", "not a current member");
    const teams = await teamsOfMember(db, member.id, row.userId);
    const org = { ...member, ...(row.membershipVersion === null ? {} : { membershipVersion: Number(row.membershipVersion) }),
      ...(teams.length ? { teams } : {}) };
    const scopes = JSON.parse(row.scopes) as string[];
    await sql`update "mcpAccessKey" set "lastUsedAt" = ${t} where "id" = ${row.id}`.execute(db);
    await audit.record({ action: "mcp_key.used", actorType: "user", actorId: row.userId, organizationId: row.organizationId, userId: row.userId, target: row.id, ip, detail: { via: MCP_GATEWAY_APP } });

    const iat = Math.floor(t / 1000);
    const exp = Math.min(iat + MCP_ACCESS_KEY_TOKEN_TTL_SECONDS, Math.floor(Number(row.expiresAt) / 1000));
    if (exp <= iat) throw grantError("invalid_grant", "the key has expired");
    const issuer = jwtOptions.jwt?.issuer ?? "";
    const payload = {
      iss: issuer,
      aud: MCP_AUDIENCE,
      sub: row.userId,
      client_id: MCP_ACCESS_KEY_CLIENT,
      key: row.id,
      org,
      scope: scopes.join(" "),
      iat,
      exp,
      jti: generateRandomString(32, "a-z", "A-Z", "0-9"),
    };
    const accessToken = await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: exp - iat,
      expires_at: exp,
      scope: scopes.join(" "),
      refresh_token: undefined,
      id_token: undefined,
    } as Awaited<ReturnType<OAuthExtensionGrantHandler>>;
  };
}
