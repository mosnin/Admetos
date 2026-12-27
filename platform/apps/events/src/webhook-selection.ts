import { filtersForEventType } from "@admetos/contracts";

type Candidate = {
  id: string;
  app: string;
  filter: string;
  disabledAt: number | null;
  disabledReason: string | null;
  quiet: string | null;
  instance: string | null;
};

/**
 * One snapshot, two disjoint sets. Most events only need active subscriptions.
 * A removed app can also be owed a final notice on a disabled subscription.
 * Never coalesce endpoints sharing a key. Queue order is per subscription.
 */
export async function webhookCandidates(db: D1Database, org: string, type: string, removedApp?: string) {
  const keys = filtersForEventType(type);
  const byType = keys ? ` AND filter IN (${keys.map(() => "?").join(",")})` : "";
  const select = "SELECT id, app, filter, disabled_at AS disabledAt, disabled_reason AS disabledReason, quiet, webhook_installation AS instance FROM subscriptions";
  const values = [org, ...(keys ?? [])];
  if (removedApp !== undefined) values.push(org, removedApp, ...(keys ?? []));

  async function query(indexed: boolean) {
    const active = indexed ? " INDEXED BY subscription_filter" : "";
    const disabled = indexed ? " INDEXED BY subscription_filter_final" : "";
    const first = select + active + " WHERE orgid = ? AND disabled_at IS NULL" + byType;
    const last = removedApp === undefined ? "" : " UNION ALL " + select + disabled +
      " WHERE orgid = ? AND app = ? AND disabled_at IS NOT NULL AND disabled_reason = 'uninstalled'" + byType;
    const { results } = await db.prepare(first + last).bind(...values).all<Candidate>();
    return results;
  }

  // SQLite can prefer walking all active rows even when a more selective
  // index exists. Permit a rolling deployment without either new index.
  if (!keys) return query(false);
  try {
    return await query(true);
  } catch (error) {
    if (error instanceof Error && /no such index: subscription_filter(?:_final)?\b/i.test(error.message)) {
      return query(false);
    }
    throw error;
  }
}
