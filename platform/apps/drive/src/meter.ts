import {
  Wallet,
  LedgerEntry,
  DRIVE_APP,
  BILLING_AUDIENCE,
  DRIVE_FREE_BYTES,
  DRIVE_MICROS_PER_GIB_MONTH,
  DRIVE_STORAGE_METER,
} from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger } from "@admetos/sdk/trace";
import { fileDiagnostic } from "./diagnostics.js";

const log = createLogger("drive");

/**
 * Storage metering (ADR 0053 decision 10). Each UTC day's peak bytes past the
 * free allowance is charged to the workspace wallet the next day, as one
 * `POST /v1/usage` keyed by the workspace and the day, so a retry is never a
 * second charge. A refused charge holds new bytes past the free allowance
 * until a later charge succeeds; reads are never held.
 */
export type Declined = "budget_exceeded" | "insufficient_funds" | "over_per_action_cap";
export type ChargeOutcome = { ok: true; ledgerId?: string } | { ok: false; refused: true; code: Declined } | { ok: false; refused: false };

export interface StorageMeter {
  charge(q: { org: string; idempotencyKey: string; micros: number; quantity: string; description: string }): Promise<ChargeOutcome>;
}

const GIB = 1024 ** 3;

/** What one day at `peak` bytes costs, in micro-dollars: 1/30 of the GiB-month price per GiB over the free allowance, floored. */
export function dayMicros(peak: number): number {
  const over = Math.max(0, peak - DRIVE_FREE_BYTES);
  return Math.floor((over * DRIVE_MICROS_PER_GIB_MONTH) / GIB / 30);
}

/** GiB-days as an exact decimal string with six places at most, for the usage record. */
export function gibDays(peak: number): string {
  const micro = Number((BigInt(Math.max(0, peak - DRIVE_FREE_BYTES)) * 1_000_000n) / BigInt(GIB));
  const whole = Math.floor(micro / 1_000_000);
  const frac = String(micro % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

type Day = { org_id: string; day: string; peak_bytes: number; attempts: number; statement_version: number };
const waitForPrior = `NOT EXISTS(SELECT 1 FROM storage_day earlier
 WHERE earlier.org_id=storage_day.org_id AND earlier.billed IS NULL AND earlier.day<storage_day.day)`;
/** Bill completed days in order for each workspace. An unavailable account
 * goes behind other pending work, including when it fills a whole page.
 * A lease prevents overlapping crons from racing a payment and a refusal.
 * After an interruption the same key and amount are replayed. */
export async function billStorage(
  db: D1Database,
  meter: StorageMeter,
  now: number,
  limit = 200,
  deadline?: AbortSignal,
): Promise<{ charged: number; free: number; refused: number }> {
  const today = new Date(now).toISOString().slice(0, 10);
  const { results } = await db
    .prepare(
      `SELECT org_id,day,peak_bytes,attempts,statement_version FROM storage_day
    WHERE billed IS NULL AND day<? AND (lease_until IS NULL OR lease_until<=?)
    ORDER BY coalesce(attempted_at,unixepoch(day)*1000+86400000),day,org_id LIMIT ?`,
    )
    .bind(today, now, limit)
    .all<Day>();
  const out = { charged: 0, free: 0, refused: 0 };
  const waiting = new Set<string>();
  for (const r of results) {
    if (deadline?.aborted) break;
    if (waiting.has(r.org_id)) continue;
    const micros = dayMicros(r.peak_bytes);
    let state: "free" | "charged" | "refused" = "free",
      receipt: string | null = null,
      code: Declined | null = null;
    let generation = r.attempts;
    if (micros > 0) {
      const lease = await db
        .prepare(
          `UPDATE storage_day SET attempts=attempts+1,lease_until=?1
       WHERE org_id=?2 AND day=?3 AND billed IS NULL AND peak_bytes=?4 AND attempts=?5
       AND (lease_until IS NULL OR lease_until<=?6) AND ${waitForPrior}`,
        )
        .bind(now + 15 * 60 * 1000, r.org_id, r.day, r.peak_bytes, generation, now)
        .run();
      if (!lease.meta.changes) {
        waiting.add(r.org_id);
        continue;
      }
      generation++;
      const outcome = await meter
        .charge({
          org: r.org_id,
          idempotencyKey: `drive.storage:${r.org_id}:${r.day}`,
          micros,
          quantity: gibDays(r.peak_bytes),
          description: (r.statement_version ? "Files" : "Drive") + " storage " + r.day,
        })
        .catch((): ChargeOutcome => ({ ok: false, refused: false }));
      if (outcome.ok) {
        state = "charged";
        receipt = outcome.ledgerId ?? null;
      } else if (outcome.refused) {
        state = "refused";
        code = outcome.code;
      } else {
        // Do not consume a hold or report a payment without a wallet decision.
        // Move all queued days together to keep retries in workspace order.
        await db.batch([
          db
            .prepare("UPDATE storage_day SET lease_until=NULL WHERE org_id=? AND day=? AND attempts=? AND billed IS NULL")
            .bind(r.org_id, r.day, generation),
          db
            .prepare("UPDATE storage_day SET attempted_at=? WHERE org_id=? AND billed IS NULL AND day<? AND changes()=1")
            .bind(now, r.org_id, today),
        ]);
        waiting.add(r.org_id);
        continue;
      }
    }
    const [settled] = await db.batch([
      db
        .prepare(
          `UPDATE storage_day SET billed=?1,micros=?2,ledger_id=?3,refusal=?4,lease_until=NULL,attempted_at=?5
     WHERE org_id=?6 AND day=?7 AND billed IS NULL AND attempts=?8 AND peak_bytes=?9 AND ${waitForPrior}`,
        )
        .bind(state, micros, receipt, code, now, r.org_id, r.day, generation, r.peak_bytes),
      db
        .prepare(
          `UPDATE org_usage SET writes_held=?1 WHERE org_id=?2 AND changes()=1
     AND NOT EXISTS(SELECT 1 FROM storage_day WHERE org_id=?2 AND day>?3 AND billed IS NOT NULL)`,
        )
        .bind(+(state === "refused"), r.org_id, r.day),
    ]);
    if (settled?.meta.changes) out[state]++;
    else waiting.add(r.org_id);
  }
  return out;
}

/** Billing over HTTP with Drive's platform meter token per workspace (`wallet:charge` alone, no installation). */
export function httpStorageMeter(opts: {
  issuer: string;
  clientId: string;
  clientSecret: string;
  billingUrl: string;
  fetch: typeof fetch;
}): StorageMeter {
  const tokens = new Map<string, { token: string; until: number }>();
  async function tokenFor(org: string): Promise<string> {
    const cached = tokens.get(org);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({
      issuer: opts.issuer,
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      org,
      resource: BILLING_AUDIENCE,
      scopes: ["wallet:charge"],
      fetch: opts.fetch,
      signal: AbortSignal.timeout(10_000),
    });
    tokens.set(org, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  }
  return {
    async charge(q) {
      try {
        const res = await opts.fetch(`${opts.billingUrl.replace(/\/$/, "")}/v1/usage`, {
          method: "POST",
          headers: { authorization: `Bearer ${await tokenFor(q.org)}`, "content-type": "application/json" },
          body: JSON.stringify({
            idempotencyKey: q.idempotencyKey,
            micros: q.micros,
            meter: DRIVE_STORAGE_METER,
            quantity: q.quantity,
            description: q.description,
          }),
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json().catch(() => null)) as { error?: string; entry?: unknown; wallet?: unknown } | null;
        if (res.ok) {
          const parsed = LedgerEntry.safeParse(body?.entry),
            wallet = Wallet.safeParse(body?.wallet);
          if (parsed.success && wallet.success && wallet.data.orgId === q.org) {
            const entry = parsed.data;
            if (
              entry.id &&
              entry.kind === "usage" &&
              entry.amountMicros === -q.micros &&
              entry.app === DRIVE_APP &&
              entry.meter === DRIVE_STORAGE_METER &&
              entry.quantity === q.quantity &&
              entry.description === q.description
            )
              return { ok: true, ledgerId: entry.id };
          }
        }
        if (res.status === 402 && body?.error === "insufficient_funds") return { ok: false, refused: true, code: body.error };
        if (res.status === 403 && (body?.error === "budget_exceeded" || body?.error === "over_per_action_cap"))
          return { ok: false, refused: true, code: body.error };
        return { ok: false, refused: false };
      } catch (err) {
        log.warn("billing unreachable; storage stays unbilled", fileDiagnostic(err));
        return { ok: false, refused: false };
      }
    },
  };
}

/** In-process, for tests: one balance per workspace and the keys it saw. */
export function memoryStorageMeter(balances: Record<string, number> = {}) {
  const charges = new Map<string, { org: string; micros: number; quantity: string }>();
  const meter: StorageMeter & { charges: typeof charges; down: boolean } = {
    charges,
    down: false,
    async charge(q) {
      if (meter.down) return { ok: false, refused: false };
      if (charges.has(q.idempotencyKey)) return { ok: true };
      const spent = [...charges.values()].filter((c) => c.org === q.org).reduce((s, c) => s + c.micros, 0);
      if ((balances[q.org] ?? 0) - spent < q.micros) return { ok: false, refused: true, code: "insufficient_funds" };
      charges.set(q.idempotencyKey, { org: q.org, micros: q.micros, quantity: q.quantity });
      return { ok: true };
    },
  };
  return meter;
}
