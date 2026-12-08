import { sql, type Kysely } from "kysely";

/**
 * Rate limits in D1, so they hold across every Worker isolate and survive a
 * deploy (an in-memory counter is one isolate's opinion). Each counted action
 * is a row in `rateLimitHit`; a limit is a true sliding window: at most `max`
 * rows under a key in the last `windowSeconds`, with no window edge an
 * attacker can time.
 *
 * `take` is one conditional insert, so concurrent requests cannot both pass
 * the last slot. `over` and `hit` split the same check for failure counting:
 * check before the attempt, count only when it fails.
 *
 * Keys name what they count, never a secret: `<what>:<account|ip>:<value>`.
 * An account key is the address as typed (lowercased) or the user id, so a
 * limit on an address without an account behaves exactly like one with an
 * account, and a lockout says nothing about which it is.
 */

// The rows are read and written only through raw SQL; the table types live in the migration.
export type Sql = Kysely<Record<string, never>>;

export interface Limit {
  key: string;
  max: number;
  windowSeconds: number;
}

export class Limiter {
  constructor(private readonly db: Sql) {}

  /** Count an action under `key` if fewer than `max` were counted in the window. False: refused, nothing counted. */
  async take(key: string, max: number, windowSeconds: number): Promise<boolean> {
    const now = Date.now();
    await this.sweep(key, now);
    const { rows } = await sql<{ key: string }>`
      insert into "rateLimitHit" ("key", "at", "expiresAt")
      select ${key}, ${now}, ${now + windowSeconds * 1000}
      where (select count(*) from "rateLimitHit" where "key" = ${key} and "at" > ${now - windowSeconds * 1000}) < ${max}
      returning "key"`.execute(this.db);
    return rows.length === 1;
  }

  /** Whole seconds until `key` has room again under `max` in the window (at least 1); 0 when it has room now. */
  async retryAfter(key: string, max: number, windowSeconds: number): Promise<number> {
    const now = Date.now();
    const since = now - windowSeconds * 1000;
    const { rows } = await sql<{ at: number }>`
      select "at" from "rateLimitHit" where "key" = ${key} and "at" > ${since}
      order by "at" desc limit 1 offset ${max - 1}`.execute(this.db);
    const at = rows[0]?.at;
    if (at === undefined) return 0;
    return Math.max(1, Math.ceil((Number(at) + windowSeconds * 1000 - now) / 1000));
  }

  /** Whether any of `limits` is already full. Counts nothing. */
  async over(limits: readonly Limit[]): Promise<boolean> {
    const now = Date.now();
    for (const l of limits) {
      const { rows } = await sql<{ n: number }>`
        select count(*) as "n" from "rateLimitHit" where "key" = ${l.key} and "at" > ${now - l.windowSeconds * 1000}`.execute(this.db);
      if (Number(rows[0]?.n ?? 0) >= l.max) return true;
    }
    return false;
  }

  /** Count one action under each of `limits`. */
  async hit(limits: readonly Limit[]): Promise<void> {
    const now = Date.now();
    for (const l of limits) {
      await this.sweep(l.key, now);
      await sql`insert into "rateLimitHit" ("key", "at", "expiresAt") values (${l.key}, ${now}, ${now + l.windowSeconds * 1000})`.execute(this.db);
    }
  }

  /** Delete every expired row (the cron), so keys never seen again do not stay. */
  async prune(now = Date.now(), limit = 5000): Promise<number> {
    const r = await sql`
      delete from "rateLimitHit" where rowid in (select rowid from "rateLimitHit" where "expiresAt" <= ${now} limit ${limit})`.execute(this.db);
    return Number(r.numAffectedRows ?? 0);
  }

  /** Forget every counter keyed on one of `values` (an erased person's address and id, rights.ts). */
  async forget(values: readonly string[]): Promise<void> {
    for (const v of values) {
      if (!v) continue;
      const suffix = `:${v}`;
      await sql`delete from "rateLimitHit" where substr("key", -${suffix.length}) = ${suffix}`.execute(this.db);
    }
  }

  private async sweep(key: string, now: number): Promise<void> {
    await sql`delete from "rateLimitHit" where "key" = ${key} and "expiresAt" <= ${now}`.execute(this.db);
  }
}
