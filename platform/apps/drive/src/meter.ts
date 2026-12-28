import { BILLING_AUDIENCE, DRIVE_FREE_BYTES, DRIVE_MICROS_PER_GIB_MONTH, DRIVE_STORAGE_METER } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { createLogger, errorFields } from "@admetos/sdk/trace";

const log = createLogger("drive");

/**
 * Storage metering (ADR 0053 decision 10). Each UTC day's peak bytes past the
 * free allowance is charged to the workspace wallet the next day, as one
 * `POST /v1/usage` keyed by the workspace and the day, so a retry is never a
 * second charge. A refused charge holds new bytes past the free allowance
 * until a later charge succeeds; reads are never held.
 */
export type ChargeOutcome = { ok: true } | { ok: false; refused: true; code: string } | { ok: false; refused: false };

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
  const micro = Math.floor((Math.max(0, peak - DRIVE_FREE_BYTES) * 1_000_000) / GIB);
  const whole = Math.floor(micro / 1_000_000);
  const frac = String(micro % 1_000_000).padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}

/** Bill every finished day not billed yet, oldest first. Today is never billed: its peak can still rise. */
export async function billStorage(db: D1Database, meter: StorageMeter, now: number, limit = 200): Promise<{ charged: number; free: number; refused: number }> {
  const today = new Date(now).toISOString().slice(0, 10);
  const { results } = await db.prepare("SELECT org_id, day, peak_bytes FROM storage_day WHERE billed IS NULL AND day < ? ORDER BY day LIMIT ?").bind(today, limit).all<{ org_id: string; day: string; peak_bytes: number }>();
  const out = { charged: 0, free: 0, refused: 0 };
  for (const r of results) {
    const micros = dayMicros(r.peak_bytes);
    if (micros === 0) {
      await db.batch([db.prepare("UPDATE storage_day SET billed = 'free',micros=0 WHERE org_id = ? AND day = ? AND billed IS NULL").bind(r.org_id, r.day), db.prepare("UPDATE org_usage SET writes_held = 0 WHERE org_id = ?").bind(r.org_id)]);
      out.free++;
      continue;
    }
    const res = await meter.charge({ org: r.org_id, idempotencyKey: `drive.storage:${r.org_id}:${r.day}`, micros, quantity: gibDays(r.peak_bytes), description: `Drive storage ${r.day}` });
    if (res.ok) {
      await db.batch([db.prepare("UPDATE storage_day SET billed = 'charged',micros=? WHERE org_id = ? AND day = ? AND billed IS NULL").bind(micros,r.org_id, r.day), db.prepare("UPDATE org_usage SET writes_held = 0 WHERE org_id = ?").bind(r.org_id)]);
      out.charged++;
    } else if (res.refused) {
      await db.batch([db.prepare("UPDATE storage_day SET billed = 'refused',micros=? WHERE org_id = ? AND day = ? AND billed IS NULL").bind(micros,r.org_id, r.day), db.prepare("UPDATE org_usage SET writes_held = 1 WHERE org_id = ?").bind(r.org_id)]);
      out.refused++;
    }
    // Billing unreachable: the day stays unbilled and is tried again next run.
  }
  return out;
}

/** Billing over HTTP with Drive's platform meter token per workspace (`wallet:charge` alone, no installation). */
export function httpStorageMeter(opts: { issuer: string; clientId: string; clientSecret: string; billingUrl: string; fetch: typeof fetch }): StorageMeter {
  const tokens = new Map<string, { token: string; until: number }>();
  async function tokenFor(org: string): Promise<string> {
    const cached = tokens.get(org);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org, resource: BILLING_AUDIENCE, scopes: ["wallet:charge"], fetch: opts.fetch, signal: AbortSignal.timeout(10_000) });
    tokens.set(org, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  }
  return {
    async charge(q) {
      try {
        const res = await opts.fetch(`${opts.billingUrl.replace(/\/$/, "")}/v1/usage`, {
          method: "POST",
          headers: { authorization: `Bearer ${await tokenFor(q.org)}`, "content-type": "application/json" },
          body: JSON.stringify({ idempotencyKey: q.idempotencyKey, micros: q.micros, meter: DRIVE_STORAGE_METER, quantity: q.quantity, description: q.description }),
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (res.ok) return { ok: true };
        if (res.status === 402 || res.status === 403) return { ok: false, refused: true, code: body?.error ?? String(res.status) };
        return { ok: false, refused: false };
      } catch (err) {
        log.warn("billing unreachable; storage stays unbilled", errorFields(err));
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
