import { BILLING_AUDIENCE } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";

/**
 * The wallet port (ADR 0033, decision 6). Research holds the ceiling of a
 * call before paying a provider, then captures what it cost and releases the
 * rest. Every key is derived from a receipt id, so a retry is never a second
 * charge. The billed app is `research`; `description` names who called.
 */
export interface Meter {
  hold(q: { org: string; idempotencyKey: string; micros: number; meter: string; agentId: string | null; description: string; ttlSeconds?: number }): Promise<HoldOutcome>;
  /** Capture `micros` (released when 0) and release the rest. */
  settle(q: { org: string; holdId: string; idempotencyKey: string; micros: number; meter: string }): Promise<void>;
}

export type HoldOutcome =
  | { ok: true; holdId: string }
  /** The wallet refused: `status` and `body` are billing's own (402 carries the x402 challenge, unchanged). */
  | { ok: false; status: 402 | 403; code: string; body: unknown }
  | { ok: false; status: 503; code: "billing_unavailable"; body: null };

/** Billing over HTTP with research's platform meter token per org (`wallet:charge` alone, no installation). */
export function httpMeter(opts: { issuer: string; clientId: string; clientSecret: string; billingUrl: string; fetch: typeof fetch }): Meter {
  const tokens = new Map<string, { token: string; until: number }>();
  const base = opts.billingUrl.replace(/\/$/, "");
  async function tokenFor(org: string): Promise<string> {
    const cached = tokens.get(org);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org, resource: BILLING_AUDIENCE, scopes: ["wallet:charge"], fetch: opts.fetch, signal: AbortSignal.timeout(10_000) });
    tokens.set(org, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  }
  async function post(org: string, path: string, body: unknown): Promise<Response> {
    return opts.fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenFor(org)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  }
  return {
    async hold(q) {
      let res: Response;
      try {
        res = await post(q.org, "/v1/holds", { idempotencyKey: q.idempotencyKey, micros: q.micros, meter: q.meter, description: q.description.slice(0, 200), ttlSeconds: q.ttlSeconds ?? 900, ...(q.agentId ? { agentId: q.agentId } : {}) });
      } catch {
        return { ok: false, status: 503, code: "billing_unavailable", body: null };
      }
      const json = (await res.json().catch(() => null)) as { hold?: { id?: string }; error?: string } | null;
      if (res.status === 201 || res.status === 200) {
        if (json?.hold?.id) return { ok: true, holdId: json.hold.id };
      }
      if (res.status === 402 || res.status === 403) return { ok: false, status: res.status, code: json?.error ?? (res.status === 402 ? "insufficient_funds" : "budget_exceeded"), body: json };
      return { ok: false, status: 503, code: "billing_unavailable", body: null };
    },
    async settle(q) {
      const path = `/v1/holds/${encodeURIComponent(q.holdId)}`;
      const res = q.micros > 0 ? await post(q.org, `${path}/capture`, { idempotencyKey: q.idempotencyKey, micros: q.micros, meter: q.meter, final: true }) : await post(q.org, `${path}/release`, {});
      if (!res.ok) throw new Error(`billing ${q.micros > 0 ? "capture" : "release"} answered ${res.status}`);
      await res.body?.cancel();
    },
  };
}

/** An in-process wallet for tests: one balance per org, holds, captures and the keys it saw. */
export function memoryMeter(balances: Record<string, number> = {}): Meter & { holds: Map<string, { org: string; micros: number; captured: number | null; meter: string; agentId: string | null; description: string }>; balance(org: string): number; budgetRefusals: Set<string> } {
  const holds = new Map<string, { org: string; micros: number; captured: number | null; meter: string; agentId: string | null; description: string }>();
  const byKey = new Map<string, string>();
  const budgetRefusals = new Set<string>();
  const spent = (org: string) => [...holds.values()].filter((h) => h.org === org).reduce((n, h) => n + (h.captured ?? h.micros), 0);
  return {
    holds,
    budgetRefusals,
    balance: (org) => (balances[org] ?? 0) - spent(org),
    async hold(q) {
      const seen = byKey.get(q.idempotencyKey);
      if (seen) return { ok: true, holdId: seen };
      if (budgetRefusals.has(q.org)) return { ok: false, status: 403, code: "budget_exceeded", body: { error: "budget_exceeded" } };
      if ((balances[q.org] ?? 0) - spent(q.org) < q.micros) return { ok: false, status: 402, code: "insufficient_funds", body: { error: "insufficient_funds", x402Version: 1 } };
      const id = `hold_${holds.size + 1}`;
      holds.set(id, { org: q.org, micros: q.micros, captured: null, meter: q.meter, agentId: q.agentId, description: q.description });
      byKey.set(q.idempotencyKey, id);
      return { ok: true, holdId: id };
    },
    async settle(q) {
      const h = holds.get(q.holdId);
      if (!h) throw new Error("unknown hold");
      if (h.captured !== null) return;
      if (q.micros > h.micros) throw new Error("capture over hold");
      h.captured = q.micros;
    },
  };
}
