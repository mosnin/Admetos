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
