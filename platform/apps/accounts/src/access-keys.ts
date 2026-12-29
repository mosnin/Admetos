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
  MCP_SPEND_SCOPES,
  MCP_READ_GRANT_MAX,
  MCP_FIXED_INPUT_TOOLS,
  McpFixedReadInputs,
  isMcpAccessKey,
  type OrgClaim,
} from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import type { AuditLog } from "./audit.js";
import { findOrgClaim, type Db } from "./org.js";
import type { Sql } from "./limits.js";
import { keyComparisons } from "./mcp-key-recheck.js";
import type { SigningKeyCheck } from "./mcp-public-key.js";
import { appendKeyUse, credentialState, keyPrincipalState, liveMembership } from "./mcp-identity.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { currentMembershipVersion } from "./security.js";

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
  requiresSelection: boolean;
  fixedRead?: true;
  grantUsage?: { limit: number; used: number; oncePerTool?: true };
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
  requiresSelection: number;
  fixedReadDigest?: string | null;
  readGrantLimit?: number | null;
  readGrantsUsed?: number;
  readGrantMask?: number | null;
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
export const ACCESS_KEY_SPEND_SCOPES = MCP_SPEND_SCOPES;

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

/** The plaintext is returned to the issuing handler only. */
export async function newAccessKeySecret() {
  const key = `${MCP_ACCESS_KEY_PREFIX}${generateRandomString(MCP_ACCESS_KEY_LENGTH, "a-z", "A-Z", "0-9")}`;
  return { key, keyHash: await sha256Hex(key), hint: key.slice(-4) };
}

function toKey(r: KeyRow): AccessKey {
  return {
    id: r.id,
    organizationId: r.organizationId,
    name: r.name,
    scopes: JSON.parse(r.scopes) as string[],
    requiresSelection: r.requiresSelection === 1,
    ...(r.fixedReadDigest ? { fixedRead: true as const } : {}),
    ...(r.readGrantLimit != null ? { grantUsage: { limit: r.readGrantLimit, used: r.readGrantsUsed!,
      ...(r.readGrantMask != null && { oncePerTool: true as const }) } } : {}),
    hint: r.hint,
    createdAt: Number(r.createdAt),
    expiresAt: Number(r.expiresAt),
    revokedAt: r.revokedAt === null ? null : Number(r.revokedAt),
    lastUsedAt: r.lastUsedAt === null ? null : Number(r.lastUsedAt),
  };
}

/** A key's state for a list: live, expired or revoked. */
export function keyState(key: AccessKey, now = Date.now()): "live" | "expired" | "revoked" | "exhausted" {
  if (key.revokedAt !== null) return "revoked";
  if (key.expiresAt <= now) return "expired";
  return key.grantUsage && key.grantUsage.used >= key.grantUsage.limit ? "exhausted" : "live";
}

/**
 * Mint a key for one of the person's workspaces. Returns the key itself once;
 * only its hash is kept.
 */
export async function mintAccessKey(
  db: Sql,
  adapter: Db,
  audit: AuditLog,
  input: { userId: string; organizationId: string; name: string; scopes: string[]; days: number; requiresSelection: boolean; ip?: string | null },
  now = Date.now(),
): Promise<{ key: string; record: AccessKey }> {
  if (typeof input.requiresSelection !== "boolean") throw new AccessKeyRefused("Choose how this key gets access.");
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

  const { key, keyHash, hint } = await newAccessKeySecret();
  const version = await currentMembershipVersion(db, input.organizationId, input.userId);
  const row: KeyRow = {
    id: `mak_${generateRandomString(24, "a-z", "0-9")}`,
    userId: input.userId,
    organizationId: input.organizationId,
    name,
    scopes: JSON.stringify(scopes),
    requiresSelection: input.requiresSelection ? 1 : 0,
    keyHash, hint,
    membershipVersion: version ?? null,
    createdAt: now,
    expiresAt: now + input.days * DAY_MS,
    revokedAt: null,
    lastUsedAt: null,
  };
  // Serialize the cap check with the insert. Concurrent ordinary and
  // fixed read key submissions share one account limit.
  const { rows: created } = await sql<{ id: string }>`
    insert into "mcpAccessKey" ("id", "userId", "organizationId", "name", "scopes", "keyHash", "hint", "membershipVersion", "createdAt", "expiresAt", "revokedAt", "lastUsedAt", "requiresSelection")
    select ${row.id}, ${row.userId}, ${row.organizationId}, ${row.name}, ${row.scopes}, ${row.keyHash}, ${row.hint}, ${row.membershipVersion}, ${row.createdAt}, ${row.expiresAt}, null, null, ${row.requiresSelection}
    where (select count(*) from "mcpAccessKey" where "userId" = ${row.userId}) < ${ACCESS_KEYS_PER_PERSON}
    returning id`.execute(db);
  if (created.length !== 1) throw new AccessKeyRefused(`You have ${ACCESS_KEYS_PER_PERSON} keys. Delete one you no longer use first.`);
  await audit.record({
    action: "mcp_key.created",
    actorType: "user",
    actorId: input.userId,
    organizationId: input.organizationId,
    userId: input.userId,
    target: row.id,
    ip: input.ip ?? null,
    detail: { scopes: scopes.join(" "), days: input.days, requiresSelection: input.requiresSelection },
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

export type ReadKeyMember = { role: string; teams: string; oncePerTool?: true };
type LiveKey = {
  org: OrgClaim; scopes: string[]; expiresAt: number; requiresSelection: boolean; readGrantLimit?: number;
  // Original database values for the atomic membership check on spend.
  readMember?: ReadKeyMember;
};
type KeyState = NonNullable<Awaited<ReturnType<typeof credentialState>>>;

/** Both redemption and exchange check the same live state. A malformed
 * stored scope list can never acquire a permission by falling back. */
function usable(row: KeyState, now: number): LiveKey | string {
  if (row.revokedAt !== null) return "the key was revoked";
  if (row.expiresAt <= now) return "the key has expired";
  if (!row.role) return "the person is no longer a member of the workspace";
  if (row.version !== row.membershipVersion) return "the membership changed since the key was minted";
  if (row.verified !== 1) return "unknown user or unverified email address";
  const org = liveMembership(row.organizationId, row);
  if (!org) return "the membership changed";
  const scopes: unknown = JSON.parse(row.scopes);
  if (!Array.isArray(scopes) || !scopes.length || scopes.some(s => !MCP_ACCESS_KEY_SCOPES.includes(s))) return "invalid key scopes";
  if (row.requiresSelection !== 0 && row.requiresSelection !== 1) return "invalid key selection rule";
  if (row.grantAvailable !== 1) return "the read grant limit was reached";
  const limit = row.readGrantLimit;
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1 || limit > MCP_READ_GRANT_MAX || !row.requiresSelection || row.fixedKey !== 1)) return "invalid read grant limit";
  if (row.perToolKey !== 0 && (row.perToolKey !== 1 || limit === null || limit > MCP_FIXED_INPUT_TOOLS)) return "invalid per-tool limit";
  return { org, scopes, expiresAt: row.expiresAt, requiresSelection: row.requiresSelection === 1,
    ...(limit !== null && { readGrantLimit: limit, readMember: {
      role: row.role, teams: row.teams, ...(row.perToolKey === 1 && { oncePerTool: true as const }),
    } }) };
}

/** An already traded token must still have a live key for exactly this
 * member and workspace. Every call hits Accounts' database. */
export type AccessKeyCheck = (
  keyId: string, userId: string, orgId: string, apps?: readonly string[], signingKey?: SigningKeyCheck, budget?: boolean | "plan",
) => Promise<(LiveKey & { limits: LimitSnapshot; usage?: import("./mcp-read-budget.js").KeyUsage }) | string>;

export function accessKeyCheck(db: Sql, now: () => number = Date.now): AccessKeyCheck {
  return async (keyId, userId, orgId, apps, signingKey, budget) => {
    const state = await keyPrincipalState(db, keyId, userId, orgId, apps, signingKey, budget);
    if (!state) return "unknown access key";
    const live = usable(state.identity, now());
    if (typeof live === "string") return live;
    const { readGrantsUsed, readGrantMask } = state.identity;
    const usage = budget && live.readGrantLimit !== undefined && readGrantsUsed !== undefined && readGrantMask !== undefined
      ? { used: readGrantsUsed, mask: readGrantMask } : undefined;
    return { ...live, limits: state.limits, ...(usage && { usage }) };
  };
}

function grantError(error: string, description: string): APIError {
  return new APIError("BAD_REQUEST", { error, error_description: description });
}

/** The conditional write and the cold read use one validator. Compare
 * only verified snapshots and never reuse the outcome of a prior check. */
function checkedUse(row: KeyState, at: number) {
  const state = usable(row, at);
  if (typeof state === "string") return state;
  const iat = Math.floor(at / 1000);
  const exp = Math.min(iat + MCP_ACCESS_KEY_TOKEN_TTL_SECONDS, Math.floor(Number(row.expiresAt) / 1000));
  if (exp <= iat) return "the key has expired";
  let inputs: McpFixedReadInputs | undefined;
  if (row.inputReview !== null) {
    try { inputs = McpFixedReadInputs.parse(JSON.parse(row.inputReview)); }
    catch { return "invalid fixed read inputs"; }
  }
  if (inputs?.issueTogether && !state.readMember?.oncePerTool) return "invalid group requirement";
  if (state.readMember?.oncePerTool && (!inputs || inputs.hashes.length !== state.readGrantLimit)) return "invalid per-tool inputs";
  return { userId: row.userId, keyId: row.id, org: state.org,
    ...(state.readMember?.oncePerTool && { oncePerTool: true as const }), scopes: state.scopes, iat, exp,
    ...(state.readGrantLimit === undefined ? {} : { metered: true as const }),
    ...(inputs ? { inputs } : {}) };
}

/** Issuer-side key use. Even a match must commit a fresh successful-use
 * audit row at the primary database before returning a claim. */
export function accessKeyUse(db: Sql, audit: AuditLog, now: () => number, compare: boolean) {
  const previous = compare ? keyComparisons() : undefined;
  return async (key: string, ip: string | null) => {
    if (!isMcpAccessKey(key)) throw grantError("invalid_grant", "not an access key");
    const digest = await sha256Hex(key);
    if (previous) {
      const at = now();
      const match = previous.lookup(digest, at);
      if (match) {
        const value = checkedUse(match, at);
        // Only a definite zero-row result can fall back after this write.
        // Never catch an error and re-submit an uncertain audit operation.
        if (typeof value !== "string" && await appendKeyUse(db, match, digest, ip, at)) return value;
        previous.forget(digest, match);
      }
    }
    const row = await credentialState(db, { hash: digest });
    if (!row) throw grantError("invalid_grant", "unknown access key");
    const at = now();
    const value = checkedUse(row, at);
    if (typeof value === "string") {
      await audit.record({ action: "mcp_key.refused", actorType: "user", actorId: row.userId,
        organizationId: row.organizationId, userId: row.userId, target: row.id, outcome: "failure", ip, detail: { reason: value } });
      throw grantError("invalid_grant", value);
    }
    if (!(await appendKeyUse(db, row, digest, ip, at))) {
      throw grantError("invalid_grant", "the access key or membership changed");
    }
    previous?.remember(digest, row, at);
    return value;
  };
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
export function accessKeyGrant(
  jwtOptions: JwtOptions, db: Sql, audit: AuditLog, now: () => number = Date.now, compare = false,
): OAuthExtensionGrantHandler {
  const use = accessKeyUse(db, audit, now, compare);
  return async ({ ctx, provider }) => {
    const { client } = await provider.authenticateClient();
    const meta = clientAppMetadata(client.metadata);
    if (client.tokenEndpointAuthMethod === "none" || !meta || meta.appId !== MCP_GATEWAY_APP || !meta.firstParty) {
      throw grantError("unauthorized_client", "only the MCP gateway may trade access keys");
    }
    const body = (ctx.body ?? {}) as Record<string, unknown>;
    const key = typeof body.access_key === "string" ? body.access_key : "";
    const { userId, keyId, org, scopes, iat, exp, inputs, metered, oncePerTool } = await use(key, ctx.request?.headers.get("cf-connecting-ip") ?? null);
    const issuer = jwtOptions.jwt?.issuer ?? "";
    const payload = {
      iss: issuer,
      aud: MCP_AUDIENCE,
      sub: userId,
      client_id: MCP_ACCESS_KEY_CLIENT,
      key: keyId,
      ...(metered ? { admetos_metered_read: true } : {}),
      ...(oncePerTool && { admetos_key_once: true }),
      ...(inputs ? { admetos_read_inputs: inputs } : {}),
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
