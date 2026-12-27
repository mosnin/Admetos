import { WEBHOOK_LIMITS as limits, WebhookStatus, type WebhookBinding } from "@admetos/contracts";
import { installationRef } from "./installations.js";

/** Bind the workspace and app as ?1 and ?2. A preflight is only an optimization.
 * This predicate must be inside every statement that adds a live subscription. */
export const liveRoom = `(SELECT count(*) FROM subscriptions INDEXED BY live_app_subscriptions
  WHERE orgid = ?1 AND app = ?2 AND disabled_at IS NULL) < ${limits.active}`;

export async function prepareWebhook(db: D1Database, binding: WebhookBinding, sealed: string): Promise<boolean> {
  const { orgId, appId, id, installation, filter, endpoint, quiet, createdAt } = binding;
  const result = await db.prepare(
    `INSERT INTO pending_webhooks (orgid, app, id, webhook_installation, filter, endpoint, quiet, secret, created_at, expires_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
     WHERE (SELECT count(*) FROM pending_webhooks WHERE orgid = ?1 AND app = ?2 AND expires_at > ?9) < ${limits.prepared}
       AND NOT EXISTS (SELECT 1 FROM org_purges WHERE orgid = ?1)`,
  ).bind(orgId, appId, id, installationRef(installation), filter, endpoint,
    quiet ? JSON.stringify(quiet) : null, sealed, createdAt, createdAt + limits.preparationMs).run();
  return result.meta.changes > 0;
}

type Observation = {
  orgId: string; appId: string; id: string; filter: string; endpoint: string; quiet: string | null;
  installation: string; createdAt: number; expiresAt: number | null; pausedUntil: number | null;
  disabledAt: number | null; reason: string | null;
};

/** One snapshot, by primary key. Never read any secret into this result. */
function observation(db: D1Database, org: string, app: string, id: string, now: number) {
  const fields = `orgid AS orgId, app AS appId, id, filter, endpoint, quiet,
    webhook_installation AS installation, created_at AS createdAt`;
  return db.prepare(
    `SELECT ${fields}, expires_at AS expiresAt, NULL AS pausedUntil, NULL AS disabledAt, NULL AS reason
       FROM pending_webhooks WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND expires_at > ?4
     UNION ALL
     SELECT ${fields}, NULL, paused_until, disabled_at, disabled_reason
       FROM subscriptions WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation IS NOT NULL
         AND (disabled_at IS NULL OR disabled_reason <> 'unsubscribed')`,
  ).bind(org, app, id, now);
}

function view(row?: Observation | null): WebhookStatus | null {
  if (!row) return null;
  const { orgId, appId, id, filter, endpoint, createdAt, expiresAt, pausedUntil, disabledAt, reason } = row;
  const binding = {
    webhookVersion: 1, orgId, appId, id, installation: JSON.parse(row.installation), filter, endpoint, createdAt,
    ...(row.quiet !== null && { quiet: JSON.parse(row.quiet) }),
  };
  const state = expiresAt !== null ? { state: "prepared", expiresAt } :
    disabledAt !== null ? { state: "disabled", reason, disabledAt } :
    pausedUntil !== null ? { state: "paused", pausedUntil } : { state: "active" };
  const status = WebhookStatus.safeParse({ binding, ...state });
  if (!status.success) throw new Error("Invalid webhook registration in storage");
  return status.data;
}

export async function inspectWebhook(db: D1Database, org: string, app: string, id: string, now: number) {
  return view(await observation(db, org, app, id, now).first<Observation>());
}

/** Only the original pending row can be promoted. It is consumed in the same
 * transaction. A concurrent activation sees the winner. At capacity the
 * untouched preparation can be retried up to the original expiry. */
export async function activateWebhook(db: D1Database, binding: WebhookBinding, now: number) {
  const { orgId, appId, id, installation } = binding;
  const args = [orgId, appId, id, installationRef(installation), now];
  // No future delivery can belong to an earlier generation of this same
  // Accounts row. Release its positions even if no worker saw a removal.
  // Never infer ordering between distinct ids, or for a legacy row.
  const cleanup = installation.generation === 1 ? [] : [
    db.prepare(
      `UPDATE subscriptions INDEXED BY live_app_subscriptions
          SET disabled_at = ?5, disabled_reason = 'unsubscribed', secret = ''
        WHERE orgid = ?1 AND app = ?2 AND disabled_at IS NULL AND webhook_installation IS NOT NULL
          AND json_extract(webhook_installation, '$.id') = ?6
          AND json_extract(webhook_installation, '$.generation') < ?7
          AND EXISTS (SELECT 1 FROM pending_webhooks WHERE orgid = ?1 AND app = ?2
            AND id = ?3 AND webhook_installation = ?4 AND expires_at > ?5)
          AND NOT EXISTS (SELECT 1 FROM org_purges WHERE orgid = ?1)`,
    ).bind(...args, installation.id, installation.generation),
  ];
  const results = await db.batch<Observation>([
    ...cleanup,
    db.prepare(
      `INSERT INTO subscriptions (orgid, app, id, webhook_installation, filter, endpoint, quiet, secret, created_at)
       SELECT orgid, app, id, webhook_installation, filter, endpoint, quiet, secret, created_at
       FROM pending_webhooks
       WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation = ?4 AND expires_at > ?5
         AND ${liveRoom} AND NOT EXISTS (SELECT 1 FROM org_purges WHERE orgid = ?1)`,
    ).bind(...args),
    db.prepare(
      `DELETE FROM pending_webhooks WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation = ?4
       AND EXISTS (SELECT 1 FROM subscriptions WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation = ?4)`,
    ).bind(...args.slice(0, 4)),
    observation(db, orgId, appId, id, now),
  ]);
  return view(results.at(-1)!.results[0]);
}

/** Cover a simultaneous promotion in either direction. A retired signing key
 * has no further service use. A send already in progress can still finish. */
export async function retireWebhook(db: D1Database, binding: WebhookBinding, now: number) {
  const args = [binding.orgId, binding.appId, binding.id, installationRef(binding.installation), now];
  const results = await db.batch([
    db.prepare(
      `DELETE FROM pending_webhooks WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation = ?4 AND expires_at > ?5`,
    ).bind(...args),
    db.prepare(
      `UPDATE subscriptions SET disabled_at = COALESCE(disabled_at, ?5), disabled_reason = 'unsubscribed', secret = ''
       WHERE orgid = ?1 AND app = ?2 AND id = ?3 AND webhook_installation = ?4
         AND (disabled_at IS NULL OR disabled_reason <> 'unsubscribed')`,
    ).bind(...args),
  ]);
  return results.some(r => r.meta.changes > 0);
}

/** Expiration is immediate for reads and promotions, independent of this bounded cleanup. */
export async function pruneWebhooks(db: D1Database, now: number) {
  const result = await db.prepare(
    `DELETE FROM pending_webhooks WHERE rowid IN (
       SELECT rowid FROM pending_webhooks WHERE expires_at <= ? ORDER BY expires_at LIMIT 500
     )`,
  ).bind(now).run();
  return result.meta.changes;
}
