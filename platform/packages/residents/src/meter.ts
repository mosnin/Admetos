/**
 * Opt-in wallet port for a resident hosted under one verified Govern principal.
 * No changes to the legacy billingWallet or to how the host prices a turn.
 */
import { AgentId, RESIDENTS_APP } from "@admetos/contracts";
import { AdmetosError, productMeter, type MeterHold, type MeterPlan, type ProductMeterOptions } from "@admetos/sdk/meter";
import type { WalletPort } from "./ports.js";

export interface MeteredWalletOptions extends Omit<ProductMeterOptions, "appId" | "agentId"> {
  /** A resident host dedicated to this verified agent and workspace. */
  agentId: string;
  /** Durably save the exact command at its immutable operation key before submission.
   * Return true only for the original command or its exact match. Fence by hold for release. */
  save(plan: MeterPlan, signal: AbortSignal): boolean | Promise<boolean>;
  now?: () => number;
  /** Time required before expiration at a preflight. Default 30 seconds. */
  minRemainingMs?: number;
}

export function meteredWallet(options: MeteredWalletOptions): WalletPort {
  const { orgId, agentId, now = Date.now, minRemainingMs = 30_000, timeoutMs = 10_000 } = options;
  if (
    !AgentId.safeParse(agentId).success ||
    typeof options.save !== "function" ||
    typeof options.authorize !== "function" ||
    typeof options.token !== "function" ||
    !Number.isSafeInteger(minRemainingMs) ||
    minRemainingMs < 0
  )
    throw new AdmetosError("invalid_argument");
  const save = options.save.bind(options);
  const meter = productMeter({
    ...options,
    appId: RESIDENTS_APP,
    agentId,
    token: options.token.bind(options),
    authorize: options.authorize.bind(options),
  });
  function live(hold: MeterHold, spentMicros: number) {
    const t = now();
    return (
      Number.isSafeInteger(t) &&
      t >= 0 &&
      hold.state === "open" &&
      hold.capturedMicros === spentMicros &&
      hold.remainingMicros > 0 &&
      hold.meter === "resident.turn" &&
      Date.parse(hold.expiresAt) - t > minRemainingMs
    );
  }
  async function record(org: string, plan: MeterPlan) {
    if (org !== orgId) throw new AdmetosError("forbidden");
    const controller = new AbortController();
    const signal = controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const stopped = new Promise<false>((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
      if ((await Promise.race([save(plan, signal), stopped])) === true && !signal.aborted) return;
    } catch {
      // Do not include a journal exception in a host log.
    } finally {
      clearTimeout(timer);
    }
    throw new AdmetosError("precondition_failed");
  }
  return {
    async hold({ org, idempotencyKey, micros, agentId: actor }) {
      if (actor !== agentId || org !== orgId) return { refused: "different resident" };
      const plan = meter.prepare({ kind: "hold", idempotencyKey, micros, meter: "resident.turn" });
      try {
        await record(org, plan);
        const reply = await meter.submit(plan);
        if (reply.state === "refused") return { refused: reply.code };
        // A replay may belong to a prior process that already called a model.
        if (reply.state === "recorded" && reply.kind === "hold" && !reply.replayed && live(reply.hold, 0))
          return { id: reply.hold.id };
      } catch {
        // No positive fresh reservation. Inspect the private journal before deciding what to do next.
      }
      return { refused: "no confirmed new reservation" };
    },
    async checkHold({ org, holdId, agentId: actor, spentMicros, signal }) {
      if (org !== orgId || actor !== agentId) return false;
      // The unkeyed state query never changes the hold.
      const state = await meter.inspect(meter.prepare({ kind: "release", holdId }), { signal });
      return state.state === "current" && live(state.hold, spentMicros);
    },
    async capture({ org, holdId, idempotencyKey, micros }) {
      const plan = meter.prepare({ kind: "capture", holdId, idempotencyKey, micros, meter: "resident.model" });
      await record(org, plan);
      try {
        const reply = await meter.submit(plan);
        if (reply.state === "recorded" && reply.kind === "capture") return;
      } catch (e) {
        if (!(e instanceof AdmetosError) || !e.sent || (e.code !== "unavailable" && e.code !== "invalid_response")) throw e;
        // An ambiguous reply permits one read only. A missing row never authorizes a new submission.
        const receipt = await meter.inspect(plan);
        if (receipt.state === "recorded" && receipt.kind === "capture") return;
      }
      throw new AdmetosError("precondition_failed", true);
    },
    async release({ org, holdId }) {
      const plan = meter.prepare({ kind: "release", holdId });
      await record(org, plan);
      const reply = await meter.submit(plan);
      if (reply.state !== "current") throw new AdmetosError("precondition_failed", true);
    },
  };
}
