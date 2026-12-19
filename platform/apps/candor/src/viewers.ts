import { normalizeEmail } from "./core/access.js";
import { generateDek, keyedHash, openText, sealText, unwrapDek, wrapDek } from "./core/crypto.js";
import type { Actor } from "./core/audit.js";
import { iso, newId } from "./ids.js";
import { kekFor, type Keyring } from "./kek.js";
import { appendLog } from "./log.js";

/**
 * Guests' identities (ADR 0078 decisions 3 and 5). A viewer row holds:
 * - `email_hmac`: a keyed hash of `<org>/<normalised address>`, the only way
 *   to find a viewer by address; the same address in two orgs hashes
 *   differently, so neither org can match the other's guests.
 * - `sealed_identity`: the address, sealed under the viewer's own data key
 *   with the viewer id as additional data.
 * - `dek_wrapped`, `kek_id`: that data key, wrapped under a KEK.
 * - `pseudonym`: `gst_` + a keyed hash of `<org>/<viewer id>`, the only name
 *   the disclosure log, events and watermarks ever use.
 * Export and erasure are both written to the disclosure log, in the same
 * step as the data they release or destroy.
 */
export interface GuestKeys {
  /** CANDOR_HMAC_KEY: keyed hashes of addresses, network addresses and pseudonyms. */
  hmac: CryptoKey;
  ring: Keyring;
}

export function emailHash(keys: GuestKeys, org: string, email: string): Promise<string> {
  return keyedHash(keys.hmac, "email", `${org}/${normalizeEmail(email)}`);
}

/** A network address is kept only as this, beside a country code. */
export function ipHash(keys: GuestKeys, org: string, ip: string): Promise<string> {
  return keyedHash(keys.hmac, "ip", `${org}/${ip.trim().toLowerCase()}`);
}

export async function guestPseudonym(keys: GuestKeys, org: string, viewerId: string): Promise<string> {
  return `gst_${(await keyedHash(keys.hmac, "pseudonym", `${org}/${viewerId}`)).slice(0, 32)}`;
}

interface ViewerRow {
  id: string;
  sealed_identity: string | null;
  dek_wrapped: string | null;
  kek_id: string | null;
  pseudonym: string;
  created_at: string;
  erased_at: string | null;
}

/** The viewer for this address in `org`, made on first sight. */
export async function ensureViewer(db: D1Database, keys: GuestKeys, org: string, email: string, now: number): Promise<{ id: string; pseudonym: string; created: boolean }> {
  const hash = await emailHash(keys, org, email);
  const found = await db.prepare("SELECT id, pseudonym FROM viewers WHERE org_id = ? AND email_hmac = ?").bind(org, hash).first<{ id: string; pseudonym: string }>();
  if (found) return { ...found, created: false };
  const id = newId("viewer");
  const dek = generateDek();
  try {
    const sealed = await sealText(dek, JSON.stringify({ email: normalizeEmail(email) }), id);
    const w = await wrapDek(dek, keys.ring.current, id);
    const pseudonym = await guestPseudonym(keys, org, id);
    const res = await db
      .prepare("INSERT INTO viewers (org_id, id, email_hmac, sealed_identity, dek_wrapped, kek_id, pseudonym, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (org_id, email_hmac) DO NOTHING")
      .bind(org, id, hash, sealed, w.wrapped, w.kekId, pseudonym, iso(now))
      .run();
    if (res.meta.changes) return { id, pseudonym, created: true };
  } finally {
    dek.fill(0);
  }
  const raced = await db.prepare("SELECT id, pseudonym FROM viewers WHERE org_id = ? AND email_hmac = ?").bind(org, hash).first<{ id: string; pseudonym: string }>();
  if (!raced) throw new Error("viewer vanished during creation");
  return { ...raced, created: false };
}

async function readIdentity(keys: GuestKeys, row: ViewerRow): Promise<{ email: string }> {
  if (!row.sealed_identity || !row.dek_wrapped || !row.kek_id) throw new Error("viewer identity is erased");
  const dek = await unwrapDek({ wrapped: row.dek_wrapped, kekId: row.kek_id }, kekFor(keys.ring, row.kek_id), row.id);
  try {
    return JSON.parse(await openText(dek, row.sealed_identity, row.id)) as { email: string };
  } finally {
    dek.fill(0);
  }
}

export interface ViewerExport {
  viewer: { id: string; pseudonym: string; email: string; createdAt: string };
  grants: { id: string; evidenceIds: string[]; expiresAt: string; views: number; state: string; createdAt: string }[];
  ndaAcceptances: { grantId: string; ndaRevision: number; ndaHash: string; at: string; country: string | null }[];
}

/**
 * Everything Candor holds about one viewer, in readable form. The
 * `viewer.exported` entry is written before anything is returned; if the log
 * refuses it, the export fails and nothing leaves. (Atrium returned the
 * export before its audit call, so exports were never logged.)
 */
export async function exportViewer(db: D1Database, keys: GuestKeys, org: string, viewerId: string, actor: Actor, now: number, receiptId?: string): Promise<ViewerExport | null> {
  const row = await db
    .prepare("SELECT id, sealed_identity, dek_wrapped, kek_id, pseudonym, created_at, erased_at FROM viewers WHERE org_id = ? AND id = ?")
    .bind(org, viewerId)
    .first<ViewerRow>();
  if (!row || row.erased_at) return null;
  const identity = await readIdentity(keys, row);
  const grants = await db
    .prepare("SELECT id, evidence_ids_json, expires_at, views, state, created_at FROM grants WHERE org_id = ? AND viewer_id = ? ORDER BY created_at")
    .bind(org, viewerId)
    .all<{ id: string; evidence_ids_json: string; expires_at: string; views: number; state: string; created_at: string }>();
  const ndas = await db
    .prepare("SELECT grant_id, nda_revision, nda_hash, at, country FROM nda_acceptances WHERE org_id = ? AND viewer_id = ? ORDER BY at")
    .bind(org, viewerId)
    .all<{ grant_id: string; nda_revision: number; nda_hash: string; at: string; country: string | null }>();
  await appendLog(db, org, { action: "viewer.exported", actor, subject: viewerId, data: { viewer: row.pseudonym } }, { now, ...(receiptId ? { receiptId } : {}) });
  return {
    viewer: { id: row.id, pseudonym: row.pseudonym, email: identity.email, createdAt: row.created_at },
    grants: grants.results.map((g) => ({ id: g.id, evidenceIds: JSON.parse(g.evidence_ids_json) as string[], expiresAt: g.expires_at, views: g.views, state: g.state, createdAt: g.created_at })),
    ndaAcceptances: ndas.results.map((n) => ({ grantId: n.grant_id, ndaRevision: n.nda_revision, ndaHash: n.nda_hash, at: n.at, country: n.country })),
  };
}

/**
 * Erase a viewer: shred the data key and the sealed address, replace the
 * address hash with a tombstone (so the address no longer finds the row),
 * drop pending codes, end sessions and revoke active grants. All of it and
 * the `viewer.erased` entry commit in one batch. The pseudonym stays, so the
 * log still reads as one person without saying who. Returns false when there
 * was nothing to erase.
 */
export async function eraseViewer(db: D1Database, org: string, viewerId: string, actor: Actor, now: number, receiptId?: string): Promise<boolean> {
  const row = await db.prepare("SELECT email_hmac, pseudonym, erased_at FROM viewers WHERE org_id = ? AND id = ?").bind(org, viewerId).first<{ email_hmac: string; pseudonym: string; erased_at: string | null }>();
  if (!row || row.erased_at) return false;
  const at = iso(now);
  const revoked = await db.prepare("SELECT count(*) AS n FROM grants WHERE org_id = ? AND viewer_id = ? AND state IN ('active', 'suspended')").bind(org, viewerId).first<{ n: number }>();
  await appendLog(
    db,
    org,
    { action: "viewer.erased", actor, subject: viewerId, data: { viewer: row.pseudonym, grantsRevoked: revoked?.n ?? 0 } },
    {
      now,
      ...(receiptId ? { receiptId } : {}),
      with: [
        db
          .prepare("UPDATE viewers SET sealed_identity = NULL, dek_wrapped = NULL, kek_id = NULL, email_hmac = ?, erased_at = ? WHERE org_id = ? AND id = ? AND erased_at IS NULL")
          .bind(`erased:${viewerId}`, at, org, viewerId),
        db.prepare("DELETE FROM otp_codes WHERE org_id = ? AND email_hmac = ?").bind(org, row.email_hmac),
        db.prepare("UPDATE viewer_sessions SET ended_at = ? WHERE org_id = ? AND viewer_id = ? AND ended_at IS NULL").bind(at, org, viewerId),
        db.prepare("UPDATE grants SET state = 'revoked' WHERE org_id = ? AND viewer_id = ? AND state IN ('active', 'suspended')").bind(org, viewerId),
      ],
    },
  );
  return true;
}
