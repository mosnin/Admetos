import { filterCovers, type InstallationGrant } from "@admetos/contracts";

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
 */
export interface InstallationDirectory {
  grant(orgId: string, app: string): Promise<InstallationGrant | null>;
}

/** Used when no directory is bound: every check fails closed. */
export const unconfiguredDirectory: InstallationDirectory = {
  async grant() {
    throw new Error("installation directory is not configured");
  },
};

/** One answer per (org, app) for the life of the returned directory: one queue batch. */
export function memoDirectory(dir: InstallationDirectory): InstallationDirectory {
  const seen = new Map<string, Promise<InstallationGrant | null>>();
  return {
    grant(orgId, app) {
      const key = `${orgId}\u0000${app}`;
      let p = seen.get(key);
      if (!p) {
        p = dir.grant(orgId, app);
        seen.set(key, p);
        p.catch(() => seen.delete(key));
      }
      return p;
    },
  };
}

/** Whether the grant lets the app receive every type `filter` matches. */
export function grantCovers(grant: InstallationGrant, filter: string): boolean {
  return grant.subscribes.some((g) => filterCovers(g, filter));
}

export type DisabledReason = "unsubscribed" | "failing" | "uninstalled" | "not_granted";

/** The reasons the bus disables for, which the app may undo with an explicit enable. */
export const ENABLEABLE_REASONS: readonly DisabledReason[] = ["failing", "uninstalled", "not_granted"];

/** Turn off every active subscription the app holds in the org: it is no longer installed there. */
export function disableAppSubscriptions(db: D1Database, orgid: string, app: string, now: number): Promise<D1Result> {
  return db
    .prepare("UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'uninstalled' WHERE orgid = ? AND app = ? AND disabled_at IS NULL")
    .bind(now, orgid, app)
    .run();
}

/** Turn off one subscription whose filter the installation no longer grants. */
export function disableUngranted(db: D1Database, orgid: string, id: string, now: number): Promise<D1Result> {
  return db
    .prepare("UPDATE subscriptions SET disabled_at = ?, disabled_reason = 'not_granted' WHERE id = ? AND orgid = ? AND disabled_at IS NULL")
    .bind(now, id, orgid)
    .run();
}
