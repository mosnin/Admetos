import { BILLING_AUDIENCE, creditsToMicros } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";

/**
 * The workspace wallet, for Instant calls (ADR 0035 decision 12): hold the
 * most a call may cost before it runs, then capture what it cost. Billing's
 * holds are the atomic reservation; Govern's budgets on an agent apply to
 * the hold because it names the agent.
 */
export interface Wallet {
  hold(orgId: string, h: { key: string; credits: number; agentId?: string; description: string }): Promise<{ ok: true; holdId: string } | { ok: false; code: "payment_required" | "wallet_unavailable" }>;
  /** Charge `micros` (at most the hold) and release the rest. Zero releases the whole hold. */
  settle(orgId: string, holdId: string, key: string, micros: number): Promise<void>;
}

const METER = "connections.instant";
const HOLD_TTL_SECONDS = 300;

/** Billing over HTTP, with the service's own machine token per org (client credentials, the billing audience, `wallet:charge`). */
export function httpWallet(opts: { issuer: string; clientId: string; clientSecret: string; billingUrl: string; fetch: typeof fetch }): Wallet {
  const base = opts.billingUrl.replace(/\/$/, "");
  const tokens = new Map<string, { token: string; until: number }>();
  const tokenFor = async (orgId: string) => {
    const cached = tokens.get(orgId);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org: orgId, resource: BILLING_AUDIENCE, scopes: ["wallet:charge"], fetch: opts.fetch, signal: AbortSignal.timeout(10_000) });
    tokens.set(orgId, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
  const post = async (orgId: string, path: string, body: unknown) =>
    opts.fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenFor(orgId)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  return {
    async hold(orgId, h) {
      let res: Response;
      try {
        res = await post(orgId, "/v1/holds", { idempotencyKey: h.key, credits: h.credits, meter: METER, description: h.description, ttlSeconds: HOLD_TTL_SECONDS, ...(h.agentId ? { agentId: h.agentId } : {}) });
      } catch {
        return { ok: false, code: "wallet_unavailable" };
      }
      if (res.status === 402) return { ok: false, code: "payment_required" };
      const body = (await res.json().catch(() => ({}))) as { hold?: { id?: unknown } };
      if (!res.ok || typeof body.hold?.id !== "string") return { ok: false, code: res.status === 403 ? "payment_required" : "wallet_unavailable" };
      return { ok: true, holdId: body.hold.id };
    },
    async settle(orgId, holdId, key, micros) {
      const res =
        micros > 0
          ? await post(orgId, `/v1/holds/${encodeURIComponent(holdId)}/capture`, { idempotencyKey: `${key}.capture`, micros, meter: METER, final: true })
          : await post(orgId, `/v1/holds/${encodeURIComponent(holdId)}/release`, {});
      if (!res.ok) throw new Error(`billing answered ${res.status}`);
    },
  };
}

/** A wallet in memory, for tests and local runs: a balance in credits per org. */
export function memoryWallet(balances: Record<string, number> = {}) {
  const held = new Map<string, { orgId: string; micros: number }>();
  const captured: { orgId: string; holdId: string; micros: number }[] = [];
  const micros = new Map(Object.entries(balances).map(([org, credits]) => [org, creditsToMicros(credits)]));
  let seq = 0;
  const wallet: Wallet & { captured: typeof captured; balanceMicros(orgId: string): number; open(): number } = {
    captured,
    balanceMicros: (orgId) => micros.get(orgId) ?? 0,
    open: () => held.size,
    async hold(orgId, h) {
      const need = creditsToMicros(h.credits);
      const have = micros.get(orgId) ?? 0;
      if (have < need) return { ok: false, code: "payment_required" };
      micros.set(orgId, have - need);
      const holdId = `hld_${++seq}`;
      held.set(holdId, { orgId, micros: need });
      return { ok: true, holdId };
    },
    async settle(orgId, holdId, _key, charge) {
      const h = held.get(holdId);
      if (!h || h.orgId !== orgId) throw new Error("no such hold");
      const take = Math.min(charge, h.micros);
      micros.set(orgId, (micros.get(orgId) ?? 0) + (h.micros - take));
      held.delete(holdId);
      if (take > 0) captured.push({ orgId, holdId, micros: take });
    },
  };
  return wallet;
}
