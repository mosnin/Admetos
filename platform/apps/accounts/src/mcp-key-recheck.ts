import type { CredentialRow } from "./mcp-identity.js";

// A value from this table can only propose parameters for a conditional
// write, never authorize a request. No plaintext key, complete key hash,
// token, IP, email, permission document or result. The prefix can collide.
// Only the full digest computed from THIS request can match the SQL row.
export const KEY_COMPARISON_MS = 15_000;
export const KEY_COMPARISON_CAPACITY = 64;
const MAX_UNITS = 2048;
type Candidate = { readAt: number; row: Readonly<CredentialRow> };

export function keyComparisons() {
  const entries = new Map<number, Candidate>();
  // A numeric index cannot keep a reference to the parent digest string.
  const index = (digest: string) => Number.parseInt(digest.slice(0, 12), 16);
  return {
    lookup(digest: string, at: number): Readonly<CredentialRow> | undefined {
      // Insertion order, not recency of use. A hit never extends lifetime.
      for (const [key, entry] of entries) {
        if (at >= entry.readAt && at - entry.readAt < KEY_COMPARISON_MS) break;
        entries.delete(key);
      }
      const key = index(digest);
      const match = entries.get(key);
      if (!match) return;
      if (at < match.readAt || at - match.readAt >= KEY_COMPARISON_MS || match.row.expiresAt <= at) {
        entries.delete(key);
        return;
      }
      return match.row;
    },
    forget(digest: string, checked: Readonly<CredentialRow>) {
      const key = index(digest);
      if (entries.get(key)?.row === checked) entries.delete(key);
    },
    remember(digest: string, source: CredentialRow, readAt: number) {
      // Whitelist scalars even if a future identity query selects more.
      if (source.inputReview !== null || source.perToolKey !== 0) return;
      const { id, userId, organizationId, membershipVersion, requiresSelection, readGrantLimit, grantAvailable, fixedKey, scopes, expiresAt, revokedAt,
        role, verified, slug, orgName, version, teams } = source;
      const row = Object.freeze({ id, userId, organizationId, membershipVersion, requiresSelection, readGrantLimit, grantAvailable, scopes, expiresAt,
        revokedAt, role, verified, slug, orgName, version, teams, fixedKey, perToolKey: 0, inputReview: null });
      if (grantAvailable !== 1 || revokedAt !== null || expiresAt <= readAt || verified !== 1 || version !== membershipVersion ||
          Object.values(row).reduce<number>((sum, v) => sum + (typeof v === "string" ? v.length : 0), 0) > MAX_UNITS) return;
      const key = index(digest);
      entries.delete(key);
      if (entries.size >= KEY_COMPARISON_CAPACITY) entries.delete(entries.keys().next().value!);
      entries.set(key, { row, readAt });
    },
  };
}
