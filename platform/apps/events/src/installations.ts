import {
  ACCOUNTS_APP,
  ACCOUNTS_EVENT_TYPES,
  InstallationRemovedData,
  accountsUrn,
  filterCovers,
  type EventEnvelope,
  type InstallationGrant,
  type InstallationLifetime,
  type RemovedInstallationGrant,
} from "@admetos/contracts";

/**
 * Where the bus learns whether an app is installed in an org, and what that
 * installation grants (specs/events.md, "Installations"). Accounts owns
 * installations; the bus asks it rather than keeping a copy, so removing an
 * app takes effect on the next check with nothing to sync and nothing to drift.
 * In production this is a service binding to Accounts' `InstallationDirectory`
 * entrypoint, which the public internet cannot reach.
 *
 * `grant` resolves `null` when the app is not installed, and rejects when
 * Accounts cannot be asked; every caller then fails closed (refuse, or retry).
 *
 * `removedGrant` is asked for one thing only: the final delivery of an
 * `installation.removed` to the app it removed (`removalOf`). It resolves what
 * that installation granted when it was removed, or `null` unless it is that
 * app's installation in that org and is removed now.
 */
export interface InstallationDirectory {
  grant(orgId: string, app: string): Promise<InstallationGrant | null>;
  removedGrant(orgId: string, app: string, installationId: string): Promise<RemovedInstallationGrant | null>;
}

/** Used when no directory is bound: every check fails closed. */
export const unconfiguredDirectory: InstallationDirectory = {
  async grant() {
    throw new Error("installation directory is not configured");
  },
  async removedGrant() {
    throw new Error("installation directory is not configured");
  },
};

/** One answer per question for the life of the returned directory: one queue batch. */
export function memoDirectory(dir: InstallationDirectory): InstallationDirectory {
  const seen = new Map<string, Promise<unknown>>();
  function once<T>(key: string, ask: () => Promise<T>): Promise<T> {
    let p = seen.get(key) as Promise<T> | undefined;
    if (!p) {
      p = ask();
      seen.set(key, p);
      p.catch(() => seen.delete(key));
    }
    return p;
  }
  return {
    grant: (orgId, app) => once(`g\u0000${orgId}\u0000${app}`, () => dir.grant(orgId, app)),
    removedGrant: (orgId, app, id) => once(`r\u0000${orgId}\u0000${app}\u0000${id}`, () => dir.removedGrant(orgId, app, id)),
  };
}

/** The app an `installation.removed` removed, and which installation, from the event as the bus stored it. */
export type Removal = { appId: string; installationId: string; generation?: number };

/** Persist the ordered pair as one exact, opaque reference. A missing
 * reference denotes a legacy subscription only on the registration row. */
export function installationRef(lifetime?: InstallationLifetime) {
  return lifetime ? JSON.stringify({ id: lifetime.id, generation: lifetime.generation }) : null;
}

export function removalMatches(removal: Removal, instance: string | null) {
  return instance === null || (removal.generation !== undefined && instance === installationRef({
    id: removal.installationId, generation: removal.generation,
  }));
}

/**
 * Whether the event is Accounts' `installation.removed` about one of this
 * org's installations, and which: only such an event goes to the app it
 * removed (specs/events.md, "Installations"). Accounts alone may publish its
 * namespace, and the publisher is checked again here, so no other event, and
 * no copy of this one from anyone else, can reach a removed app.
 */
export function removalOf(event: EventEnvelope, publisherApp: string, orgid: string): Removal | null {
  if (publisherApp !== ACCOUNTS_APP || event.type !== ACCOUNTS_EVENT_TYPES.installationRemoved || event.orgid !== orgid) return null;
  const data = InstallationRemovedData.safeParse(event.data);
  if (!data.success || data.data.org !== orgid || event.subject !== accountsUrn("installation", data.data.installationId)) return null;
  return { appId: data.data.appId, installationId: data.data.installationId,
    ...(data.data.generation !== undefined && { generation: data.data.generation }) };
}

/**
 * Whether a subscription of the removed app gets the final delivery: the
 * removed installation granted its filter, and it is on, or was turned off
 * for this removal (by a delivery that met the app uninstalled), not before.
 */
export async function finalDeliveryAllowed(
  dir: InstallationDirectory,
  orgid: string,
  removal: Removal,
  sub: { filter: string; disabledAt: number | null; disabledReason: string | null; instance?: string | null },
): Promise<boolean> {
  const grant = await dir.removedGrant(orgid, removal.appId, removal.installationId);
  if (!grant || !grantCovers(grant, sub.filter, sub.instance) || !removalMatches(removal, sub.instance ?? null)) return false;
  return sub.disabledAt === null || (sub.disabledReason === "uninstalled" && sub.disabledAt >= grant.removedAt);
}

/** Forget a subscription its final delivery is done with: the row, its sealed secret, and anything waiting for it. */
export async function deleteSubscription(db: D1Database, orgid: string, id: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM held_deliveries WHERE orgid = ? AND subscription_id = ?").bind(orgid, id),
    db.prepare("DELETE FROM dead_letters WHERE orgid = ? AND subscription_id = ?").bind(orgid, id),
    db.prepare("DELETE FROM subscriptions WHERE id = ? AND orgid = ?").bind(id, orgid),
  ]);
}

/** Whether the grant lets the app receive every type `filter` matches. */
export function grantCovers(grant: InstallationGrant, filter: string, instance: string | null = null): boolean {
  if (instance !== null && (!grant.scopes.includes("events:subscribe") || installationRef(grant.installation) !== instance)) return false;
  return grant.subscribes.some((g) => filterCovers(g, filter));
}

export type DisabledReason = "unsubscribed" | "failing" | "uninstalled" | "not_granted";

/** The reasons the bus disables for, which the app may undo with an explicit enable. */
export const ENABLEABLE_REASONS: readonly DisabledReason[] = ["failing", "uninstalled", "not_granted"];

/** An absence observed for a particular lifetime can reach its rows and
 * legacy registrations. It cannot turn off a replacement installed while
 * the directory reply was in flight. A legacy observation is unversioned. */
export function disableAppSubscriptions(db: D1Database, orgid: string, app: string, now: number, instance: string | null = null): Promise<D1Result> {
  return db
    .prepare(`UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'uninstalled'
              WHERE orgid = ? AND app = ? AND disabled_at IS NULL
              AND (webhook_installation IS NULL OR webhook_installation = ?)`)
    .bind(now, orgid, app, instance)
    .run();
}

/** Turn off one subscription whose filter the installation no longer grants. */
export function disableUngranted(db: D1Database, orgid: string, id: string, now: number): Promise<D1Result> {
  return db
    .prepare("UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'not_granted' WHERE id = ? AND orgid = ? AND disabled_at IS NULL")
    .bind(now, id, orgid)
    .run();
}
