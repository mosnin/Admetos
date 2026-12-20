import { BILLING_AUDIENCE, type Scope } from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import { iso } from "./ids.js";

const log = createLogger("candor");

/**
 * Money (ADR 0078 decision 15, specs/candor.md "Money"): integer
 * micro-dollars through the workspace's wallet, every charge keyed for
 * idempotency so a retry is never a second charge.
 *
 *  - `candor.review`: one per imported review, charged before the review is
 *    made. A refusal (402 with billing's x402 challenge, 403 `budget_exceeded`)
 *    passes through unchanged and nothing is made; billing not answering does
 *    not block a person, and the charge waits in `meter_outbox`.
 *  - `candor.answer_draft`: per item the LLM drafter drafted (decision 13),
 *    through a hold for the most the run may cost, captured for what was
 *    drafted and the rest released. Never for the deterministic matcher.
 *  - `candor.trust_page_day`: one per workspace per UTC day with a published
 *    trust page, from the cron.
 *
 * Billing being down never blocks a guest's view or a revocation: nothing on
 * those paths charges.
 */
export const METERS = {
  review: "candor.review",
  answerDraft: "candor.answer_draft",
  trustPageDay: "candor.trust_page_day",
} as const;
export type MeterName = (typeof METERS)[keyof typeof METERS];

/** Provisional prices in micro-dollars (an owner decision before launch; specs/candor.md "Money"). */
export const PRICES: Record<MeterName, number> = {
  "candor.review": 2_000_000,
  "candor.answer_draft": 20_000,
  "candor.trust_page_day": 50_000,
};

/** Billing's answer to a charge. `refused`: billing said no (its status and body, unchanged); otherwise it did not answer. */
export type ChargeOutcome = { ok: true } | { ok: false; refused: true; status: 402 | 403; code: string; body: unknown } | { ok: false; refused: false };
export type HoldOutcome = { ok: true; holdId: string } | { ok: false; refused: true; status: 402 | 403; code: string; body: unknown } | { ok: false; refused: false };

/** The workspace wallet, as Candor uses it. */
export interface WalletPort {
  /** `POST /v1/usage`: charge now. */
  charge(q: { org: string; idempotencyKey: string; meter: MeterName; micros: number; quantity: number; agentId?: string | null }): Promise<ChargeOutcome>;
  /** `POST /v1/holds`: reserve the most a run may cost. */
  hold(q: { org: string; idempotencyKey: string; meter: MeterName; micros: number; agentId?: string | null }): Promise<HoldOutcome>;
  /** Capture `micros` of a hold (release it all when 0). Throws when billing did not take it. */
  settle(q: { org: string; holdId: string; idempotencyKey: string; meter: MeterName; micros: number }): Promise<void>;
}

/** No wallet configured: every charge reads as billing not answering. */
export const unavailableWallet: WalletPort = {
  charge: async () => ({ ok: false, refused: false }),
  hold: async () => ({ ok: false, refused: false }),
  settle: async () => {
    throw new Error("billing is not configured");
  },
};

/** Billing over HTTP, with Candor's machine token for the wallet's audience (`wallet:charge` alone). */
export function httpWallet(opts: { billingUrl: string; tokenFor(org: string, audience: string, scopes: Scope[]): Promise<string>; fetch: typeof fetch }): WalletPort {
  const base = opts.billingUrl.replace(/\/$/, "");
  async function post(org: string, path: string, body: unknown): Promise<Response> {
    return opts.fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await opts.tokenFor(org, BILLING_AUDIENCE, ["wallet:charge" as Scope])}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  }
  const refusal = (status: number, json: { error?: string } | null) =>
    ({ ok: false, refused: true, status: status as 402 | 403, code: json?.error ?? (status === 402 ? "insufficient_funds" : "budget_exceeded"), body: json }) as const;
  return {
    async charge(q) {
      try {
        const res = await post(q.org, "/v1/usage", { idempotencyKey: q.idempotencyKey, micros: q.micros, meter: q.meter, quantity: String(q.quantity), description: q.meter, ...(q.agentId ? { agentId: q.agentId } : {}) });
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        if (res.ok) return { ok: true };
        if (res.status === 402 || res.status === 403) return refusal(res.status, json);
        return { ok: false, refused: false };
      } catch (err) {
        log.warn("billing unreachable; the charge waits", errorFields(err));
        return { ok: false, refused: false };
      }
    },
    async hold(q) {
      try {
        const res = await post(q.org, "/v1/holds", { idempotencyKey: q.idempotencyKey, micros: q.micros, meter: q.meter, description: q.meter, ttlSeconds: HOLD_LAPSE_MS / 1000, ...(q.agentId ? { agentId: q.agentId } : {}) });
        const json = (await res.json().catch(() => null)) as { hold?: { id?: string }; error?: string } | null;
        if ((res.status === 200 || res.status === 201) && json?.hold?.id) return { ok: true, holdId: json.hold.id };
        if (res.status === 402 || res.status === 403) return refusal(res.status, json);
        return { ok: false, refused: false };
      } catch (err) {
        log.warn("billing unreachable; no hold", errorFields(err));
        return { ok: false, refused: false };
      }
    },
    async settle(q) {
      const path = `/v1/holds/${encodeURIComponent(q.holdId)}`;
      const res = q.micros > 0 ? await post(q.org, `${path}/capture`, { idempotencyKey: q.idempotencyKey, micros: q.micros, meter: q.meter, final: true }) : await post(q.org, `${path}/release`, {});
      if (!res.ok) throw new Error(`billing ${q.micros > 0 ? "capture" : "release"} answered ${res.status}`);
      await res.body?.cancel();
    },
  };
}

// ---- the meter outbox ------------------------------------------------------------------

export interface MeterCharge {
  org: string;
  /** Names the charge for life: a second write of the same key is the same charge. */
  key: string;
  meter: MeterName;
  quantity: number;
  agentId?: string | null;
}

/** How long a drafting hold lives at billing (`ttlSeconds` below): a capture that did not land is charged by the drain after this. */
export const HOLD_LAPSE_MS = 900_000;

/**
 * The statement that records a charge, once per key; `sent` when billing already took it. `notBefore`: the
 * drain leaves it alone until then (a hold's capture still in flight).
 */
export function meterStatement(db: D1Database, c: MeterCharge, now: number, sent = false, notBefore?: number): D1PreparedStatement {
  const micros = PRICES[c.meter] * c.quantity;
  return db
    .prepare("INSERT OR IGNORE INTO meter_outbox (org_id, idempotency_key, meter, quantity, micros, agent_id, created_at, sent_at, attempts, next_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(c.org, c.key, c.meter, c.quantity, micros, c.agentId ?? null, iso(now), sent ? iso(now) : null, sent ? 1 : 0, notBefore === undefined ? null : iso(notBefore));
}

interface MeterRow {
  org_id: string;
  idempotency_key: string;
  meter: MeterName;
  quantity: number;
  micros: number;
  agent_id: string | null;
  attempts: number;
}

/**
 * Give up retrying a charge billing never answered after this many tries; it stays listed for a person and
 * is logged as an error. With the backoff below, that is about five days of billing not answering.
 */
export const MAX_METER_ATTEMPTS = 30;
/** The wait before the next try after `attempts` unanswered ones: one minute, doubling, at most six hours. */
export function meterBackoffMs(attempts: number): number {
  return Math.min(6 * 3600_000, 60_000 * 2 ** Math.max(0, attempts - 1));
}

/** Send one recorded charge; marks it sent or refused. Billing not answering leaves it for a later run, backed off. */
async function send(db: D1Database, wallet: WalletPort, r: MeterRow, now: number): Promise<"sent" | "refused" | "waiting"> {
  const out = await wallet.charge({ org: r.org_id, idempotencyKey: r.idempotency_key, meter: r.meter, micros: r.micros, quantity: r.quantity, agentId: r.agent_id });
  if (out.ok) {
    await db.prepare("UPDATE meter_outbox SET sent_at = ?, attempts = attempts + 1 WHERE org_id = ? AND idempotency_key = ? AND sent_at IS NULL").bind(iso(now), r.org_id, r.idempotency_key).run();
    return "sent";
  }
  if (out.refused) {
    await db.prepare("UPDATE meter_outbox SET refused_at = ?, refused_code = ?, attempts = attempts + 1 WHERE org_id = ? AND idempotency_key = ? AND sent_at IS NULL").bind(iso(now), out.code.slice(0, 64), r.org_id, r.idempotency_key).run();
    return "refused";
  }
  const attempts = r.attempts + 1;
  await db
    .prepare("UPDATE meter_outbox SET attempts = attempts + 1, next_at = ? WHERE org_id = ? AND idempotency_key = ? AND sent_at IS NULL")
    .bind(iso(now + meterBackoffMs(attempts)), r.org_id, r.idempotency_key)
    .run();
  if (attempts >= MAX_METER_ATTEMPTS) log.error("a charge billing never answered was abandoned", { event: "candor.meter_abandoned", orgId: r.org_id, meter: r.meter, idempotencyKey: r.idempotency_key, attempts });
  return "waiting";
}

/** Send every charge still waiting and due, oldest first. */
export async function drainMeter(db: D1Database, wallet: WalletPort, now: number, limit = 100): Promise<{ sent: number; refused: number; waiting: number }> {
  const { results } = await db
    .prepare(
      "SELECT org_id, idempotency_key, meter, quantity, micros, agent_id, attempts FROM meter_outbox WHERE sent_at IS NULL AND refused_at IS NULL AND attempts < ? AND (next_at IS NULL OR next_at <= ?) ORDER BY created_at LIMIT ?",
    )
    .bind(MAX_METER_ATTEMPTS, iso(now), limit)
    .all<MeterRow>();
  const out = { sent: 0, refused: 0, waiting: 0 };
  for (const r of results) out[await send(db, wallet, r, now)]++;
  return out;
}

/** Mark a recorded charge as taken by billing, once something other than the drain (a hold's capture) took it. */
export function meterSentStatement(db: D1Database, org: string, key: string, now: number): D1PreparedStatement {
  return db.prepare("UPDATE meter_outbox SET sent_at = ?, attempts = attempts + 1 WHERE org_id = ? AND idempotency_key = ? AND sent_at IS NULL").bind(iso(now), org, key);
}

/**
 * One `candor.trust_page_day` per workspace per UTC day with a published
 * page, recorded once by key whatever the number of runs, then sent with the
 * rest. Returns how many days it recorded.
 */
export async function recordTrustPageDays(db: D1Database, now: number, opts: { batch?: number; maxBatches?: number } = {}): Promise<number> {
  const day = iso(now).slice(0, 10);
  const batch = opts.batch ?? 1000;
  const maxBatches = opts.maxBatches ?? 50;
  let recorded = 0;
  // Each pass leaves out the workspaces already recorded for the day, so the next pass reaches the ones after them.
  for (let pass = 0; pass < maxBatches; pass++) {
    // A workspace that ended (deleted, or Candor removed) is never charged, whatever its page's state.
    const { results } = await db
      .prepare(
        `SELECT DISTINCT org_id FROM trust_pages p WHERE state = 'published' AND published_version IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM ended_orgs e WHERE e.org_id = p.org_id)
           AND NOT EXISTS (SELECT 1 FROM meter_outbox m WHERE m.org_id = p.org_id AND m.idempotency_key = ? || p.org_id || ?)
         ORDER BY org_id LIMIT ?`,
      )
      .bind(`${METERS.trustPageDay}:`, `:${day}`, batch)
      .all<{ org_id: string }>();
    if (!results.length) break;
    const done = await db.batch(results.map((r) => meterStatement(db, { org: r.org_id, key: `${METERS.trustPageDay}:${r.org_id}:${day}`, meter: METERS.trustPageDay, quantity: 1 }, now)));
    recorded += done.reduce((n, d) => n + ((d as D1Result).meta.changes ? 1 : 0), 0);
    if (results.length < batch) break;
  }
  return recorded;
}
