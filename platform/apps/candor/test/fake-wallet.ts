import type { ChargeOutcome, HoldOutcome, MeterName, WalletPort } from "../src/meter.js";

/**
 * The workspace wallet, in memory, as billing answers Candor: one balance per
 * workspace, charges and holds keyed for idempotency (a key seen before
 * answers as it did and spends nothing more), a budget refusal per
 * workspace, and a `down` switch for billing not answering. Every call is
 * recorded.
 */
export function fakeWallet(balances: Record<string, number> = {}) {
  const charges = new Map<string, { org: string; meter: MeterName; micros: number; quantity: number; agentId: string | null }>();
  const holds = new Map<string, { org: string; key: string; meter: MeterName; micros: number; captured: number | null }>();
  const holdByKey = new Map<string, string>();
  const calls: { op: "charge" | "hold" | "settle"; org: string; key: string; micros: number }[] = [];
  const state = { down: false, budgetRefused: new Set<string>() };
  const spent = (org: string) =>
    [...charges.values()].filter((c) => c.org === org).reduce((n, c) => n + c.micros, 0) + [...holds.values()].filter((h) => h.org === org).reduce((n, h) => n + (h.captured ?? h.micros), 0);
  const refuse = (org: string, micros: number): (ChargeOutcome & HoldOutcome) | null => {
    if (state.budgetRefused.has(org)) return { ok: false, refused: true, status: 403, code: "budget_exceeded", body: { error: "budget_exceeded", message: "over the workspace's budget" } };
    if ((balances[org] ?? 0) - spent(org) < micros) return { ok: false, refused: true, status: 402, code: "insufficient_funds", body: { error: "insufficient_funds", x402Version: 1, accepts: [{ scheme: "exact" }] } };
    return null;
  };
  const port: WalletPort = {
    async charge(q) {
      calls.push({ op: "charge", org: q.org, key: q.idempotencyKey, micros: q.micros });
      if (state.down) return { ok: false, refused: false };
      if (charges.has(q.idempotencyKey)) return { ok: true };
      const no = refuse(q.org, q.micros);
      if (no) return no;
      charges.set(q.idempotencyKey, { org: q.org, meter: q.meter, micros: q.micros, quantity: q.quantity, agentId: q.agentId ?? null });
      return { ok: true };
    },
    async hold(q) {
      calls.push({ op: "hold", org: q.org, key: q.idempotencyKey, micros: q.micros });
      if (state.down) return { ok: false, refused: false };
      const seen = holdByKey.get(q.idempotencyKey);
      if (seen) return { ok: true, holdId: seen };
      const no = refuse(q.org, q.micros);
      if (no) return no;
      const id = `hold_${holds.size + 1}`;
      holds.set(id, { org: q.org, key: q.idempotencyKey, meter: q.meter, micros: q.micros, captured: null });
      holdByKey.set(q.idempotencyKey, id);
      return { ok: true, holdId: id };
    },
    async settle(q) {
      calls.push({ op: "settle", org: q.org, key: q.idempotencyKey, micros: q.micros });
      if (state.down) throw new Error("billing is down");
      const h = holds.get(q.holdId);
      if (!h) throw new Error("unknown hold");
      if (h.captured !== null) return;
      if (q.micros > h.micros) throw new Error("capture over hold");
      h.captured = q.micros;
    },
  };
  return { port, charges, holds, calls, state, balance: (org: string) => (balances[org] ?? 0) - spent(org), spent };
}

export type FakeWallet = ReturnType<typeof fakeWallet>;
