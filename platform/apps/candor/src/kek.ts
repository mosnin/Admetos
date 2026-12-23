import { importKek, rewrapDek, type Kek } from "./core/crypto.js";

/**
 * Key-encryption keys (ADR 0078 decision 5). `CANDOR_KEK` in Doppler holds
 * `<id>:<base64url 32 bytes>` entries separated by commas; the first is
 * current and wraps every new data key, the rest are kept only to unwrap
 * until the re-wrap job has moved every row off them. Rotation: put the new
 * key first, keep the old one second, let `rewrapViewers` run until
 * `pendingRewrap` is 0, then drop the old one. The keys are operator-held;
 * Candor never says "zero-access".
 */
export interface Keyring {
  current: Kek;
  byId: ReadonlyMap<string, Kek>;
}

export async function parseKeyring(spec: string): Promise<Keyring> {
  const entries = spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error("CANDOR_KEK names no key");
  const byId = new Map<string, Kek>();
  for (const e of entries) {
    const i = e.indexOf(":");
    if (i <= 0) throw new Error("a CANDOR_KEK entry is <id>:<base64url key>");
    const kek = await importKek(e.slice(0, i), e.slice(i + 1));
    if (byId.has(kek.id)) throw new Error(`CANDOR_KEK names ${kek.id} twice`);
    byId.set(kek.id, kek);
  }
  return { current: byId.get(entries[0]!.slice(0, entries[0]!.indexOf(":")))!, byId };
}

export function kekFor(ring: Keyring, id: string): Kek {
  const k = ring.byId.get(id);
  if (!k) throw new Error(`no key-encryption key ${id} in CANDOR_KEK`);
  return k;
}

/** Rows still wrapped under a key that is not current. 0 means the old key can be dropped. */
export async function pendingRewrap(db: D1Database, ring: Keyring): Promise<number> {
  const row = await db.prepare("SELECT count(*) AS n FROM viewers WHERE dek_wrapped IS NOT NULL AND kek_id <> ?").bind(ring.current.id).first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Move up to `limit` viewers' data keys onto the current KEK. Each row is
 * changed only if it still holds what was read (compare and set), so a
 * concurrent erasure or a second run never resurrects or double-wraps a key.
 * A row whose key cannot be unwrapped is left alone and counted as failed.
 */
export async function rewrapViewers(db: D1Database, ring: Keyring, limit = 200): Promise<{ rewrapped: number; failed: number }> {
  const { results } = await db
    .prepare("SELECT org_id, id, dek_wrapped, kek_id FROM viewers WHERE dek_wrapped IS NOT NULL AND kek_id <> ? LIMIT ?")
    .bind(ring.current.id, limit)
    .all<{ org_id: string; id: string; dek_wrapped: string; kek_id: string }>();
  let rewrapped = 0;
  let failed = 0;
  for (const r of results) {
    try {
      const next = await rewrapDek({ wrapped: r.dek_wrapped, kekId: r.kek_id }, kekFor(ring, r.kek_id), ring.current, r.id);
      const res = await db
        .prepare("UPDATE viewers SET dek_wrapped = ?, kek_id = ? WHERE org_id = ? AND id = ? AND dek_wrapped = ? AND kek_id = ?")
        .bind(next.wrapped, next.kekId, r.org_id, r.id, r.dek_wrapped, r.kek_id)
        .run();
      if (res.meta.changes) rewrapped++;
    } catch {
      failed++;
    }
  }
  return { rewrapped, failed };
}
