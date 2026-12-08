import type { DBAdapter, GenericEndpointContext } from "better-auth";
import { createJwk, type JwtOptions } from "better-auth/plugins/jwt";
import type { Security } from "./security.js";

/**
 * The issuer's signing keys (ADR 0028 #8). They change in one place: the
 * operator's rotation on /operator/keys, which is audited. The jwt plugin
 * never rotates on its own (no `rotationInterval`); it mints a key only when
 * the table holds no live one, which is a fresh deployment's first token.
 *
 * A rotation adds a key and makes it current, and stops signing with the old
 * one at once. The old key stays in the JWKS for `KEY_RETENTION_SECONDS`, the
 * longest lifetime of anything it signed plus the verifiers' clock tolerance,
 * so every token it signed verifies until that token has expired. After that
 * the JWKS leaves it out (the plugin's `gracePeriod`), and the cron deletes the
 * row, private half included.
 */

/** ID tokens: the longest-lived thing this issuer signs. Set explicitly in auth.ts (the provider's default). */
export const ID_TOKEN_TTL_SECONDS = 10 * 3600;
/** Access tokens for an app (auth.ts `accessTokenExpiresIn`) and the jwt plugin's session JWT (its 15 minute default). */
const ACCESS_TOKEN_TTL_SECONDS = 900;
/** How far past `exp` a verifier still accepts a token (@admetos/sdk `clockTolerance`). */
export const KEY_SKEW_SECONDS = 30;
/** How long a rotated-out key stays published. Every other signed token (machine, agent, exchange, logout) lives 300s or less. */
export const KEY_RETENTION_SECONDS = Math.max(ID_TOKEN_TTL_SECONDS, ACCESS_TOKEN_TTL_SECONDS) + KEY_SKEW_SECONDS;

export const JWKS_OPTIONS = {
  keyPairConfig: { alg: "ES256" },
  jwksPath: "/.well-known/jwks.json",
  gracePeriod: KEY_RETENTION_SECONDS,
} satisfies NonNullable<JwtOptions["jwks"]>;

type Adapter = Pick<DBAdapter, "findMany" | "deleteMany">;

interface KeyRow {
  id: string;
  createdAt: Date;
  expiresAt?: Date | null;
}

export interface SigningKey {
  kid: string;
  createdAt: Date;
  /** Absent: the current key. Set: rotated out, published until `retiresAt`. */
  rotatedAt?: Date;
  retiresAt?: Date;
}

function toDate(v: Date | string | number | null | undefined): Date | undefined {
  if (v === null || v === undefined) return undefined;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The keys the JWKS publishes, newest first. */
export async function listSigningKeys(db: Adapter, now = Date.now()): Promise<SigningKey[]> {
  const rows = await db.findMany<KeyRow>({ model: "jwks" });
  return rows
    .map((r) => {
      const createdAt = toDate(r.createdAt) ?? new Date(0);
      const rotatedAt = toDate(r.expiresAt);
      return rotatedAt
        ? { kid: r.id, createdAt, rotatedAt, retiresAt: new Date(rotatedAt.getTime() + KEY_RETENTION_SECONDS * 1000) }
        : { kid: r.id, createdAt };
    })
    .filter((k) => !k.retiresAt || k.retiresAt.getTime() > now)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Add a key and make it the only one that signs; the keys it replaces stop
 * signing now and stay published for `KEY_RETENTION_SECONDS`. Only keys older
 * than the new one are rotated out, so two rotations at once leave the newer
 * key current rather than none. Audited as `signing_key.rotated`.
 */
export async function rotateSigningKey(
  /** The auth context: its adapter, and the secret the private half is encrypted with. */
  context: { adapter: Pick<DBAdapter, "findMany" | "update">; secretConfig: unknown },
  security: Security,
  by: string,
  now = new Date(),
): Promise<{ previous: string[]; current: string }> {
  const db = context.adapter;
  const created = await createJwk({ context } as unknown as GenericEndpointContext, { jwks: JWKS_OPTIONS });
  const createdAt = toDate(created.createdAt) ?? now;
  const previous: string[] = [];
  for (const row of await db.findMany<KeyRow>({ model: "jwks" })) {
    if (row.id === created.id || row.expiresAt) continue;
    if ((toDate(row.createdAt)?.getTime() ?? 0) > createdAt.getTime()) continue;
    await db.update({ model: "jwks", where: [{ field: "id", value: row.id }], update: { expiresAt: now } });
    previous.push(row.id);
  }
  await security.audit.record({
    action: "signing_key.rotated",
    actorType: "operator",
    actorId: by,
    target: created.id,
    detail: { previousKid: previous.join(" ") || null, newKid: created.id },
  });
  return { previous, current: created.id };
}

/** Delete keys whose retention has passed. They are already out of the JWKS; this removes the private half. */
export async function pruneRetiredKeys(db: Adapter, now = Date.now()): Promise<number> {
  const before = new Date(now - KEY_RETENTION_SECONDS * 1000);
  const rows = await db.findMany<KeyRow>({ model: "jwks", where: [{ field: "expiresAt", operator: "lt", value: before }] });
  if (!rows.length) return 0;
  await db.deleteMany({ model: "jwks", where: [{ field: "id", operator: "in", value: rows.map((r) => r.id) }] });
  return rows.length;
}

/** At most this many ids in one `in (...)`: D1 binds at most 100 parameters a statement. */
const ID_CHUNK = 50;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += ID_CHUNK) out.push(items.slice(i, i + ID_CHUNK));
  return out;
}

/** Longest reason kept in the audit row. */
export const RETIRE_REASON_MAX = 200;

export type RetireOutcome = { retired: true; sessions: number; refreshTokens: number } | { retired: false; problem: "not_found" | "current" };

/**
 * Retire a rotated-out key at once, for a key that may be in the wrong hands.
 * Its row is deleted first, so the JWKS stops publishing it on the next
 * request and nothing it signed verifies here. Then everything that could have
 * been issued something it signed is ended, so none of it can be renewed:
 * every session alive at any time while it was current (from its creation to
 * its rotation; a session older than the key could still have had tokens
 * signed by it) is deleted, with `endSession` sending its back-channel logout
 * (signed with the current key), and every refresh token issued in that window
 * or belonging to one of those sessions is revoked. The current key cannot be
 * retired: rotate first. Audited as `signing_key.retired`.
 */
export async function retireSigningKey(
  db: Pick<DBAdapter, "findOne" | "findMany" | "updateMany" | "deleteMany">,
  security: Security,
  input: { kid: string; by: string; reason: string },
  endSession: (session: { id: string; userId: string }) => Promise<void>,
  now = new Date(),
): Promise<RetireOutcome> {
  const row = await db.findOne<KeyRow>({ model: "jwks", where: [{ field: "id", value: input.kid }] });
  if (!row) return { retired: false, problem: "not_found" };
  const to = toDate(row.expiresAt);
  if (!to) return { retired: false, problem: "current" };
  const from = toDate(row.createdAt) ?? new Date(0);
  await db.deleteMany({ model: "jwks", where: [{ field: "id", value: input.kid }] });

  const sessions = await db.findMany<{ id: string; userId: string }>({
    model: "session",
    where: [
      { field: "createdAt", operator: "lte", value: to },
      { field: "expiresAt", operator: "gte", value: from },
    ],
  });
  // A refresh token's createdAt is its `iat`, in whole seconds, so the window starts at the second
  // the key was created in: a token the key signed in that second must not fall before it.
  let refreshTokens = await db.updateMany({
    model: "oauthRefreshToken",
    where: [
      { field: "createdAt", operator: "gte", value: new Date(Math.floor(from.getTime() / 1000) * 1000) },
      { field: "createdAt", operator: "lte", value: to },
      { field: "revoked", value: null },
    ],
    update: { revoked: now },
  });
  for (const ids of chunks(sessions.map((s) => s.id))) {
    refreshTokens += await db.updateMany({
      model: "oauthRefreshToken",
      where: [
        { field: "sessionId", operator: "in", value: ids },
        { field: "revoked", value: null },
      ],
      update: { revoked: now },
    });
    await db.deleteMany({ model: "session", where: [{ field: "id", operator: "in", value: ids }] });
  }
  await Promise.allSettled(sessions.map((s) => endSession(s)));

  await security.audit.record({
    action: "signing_key.retired",
    actorType: "operator",
    actorId: input.by,
    target: input.kid,
    detail: { reason: input.reason.slice(0, RETIRE_REASON_MAX), sessions: sessions.length, refreshTokens: Number(refreshTokens) },
  });
  return { retired: true, sessions: sessions.length, refreshTokens: Number(refreshTokens) };
}
