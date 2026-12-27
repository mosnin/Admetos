/** Backend metering v1. The current state of a hold is not proof of a particular charge. */
import * as z from "zod";
import {
  amountMicros,
  HOLD_DEFAULT_TTL_SECONDS,
  HOLD_MAX_TTL_SECONDS,
  HOLD_MIN_TTL_SECONDS,
  Hold,
  IdempotencyKey,
  MeterKey,
  MeterQuantity,
  Micros,
  PositiveCredits,
  PositiveMicros,
} from "./billing.js";
import { AgentId, AppId } from "./ids.js";
import { argumentsHash, Sha256Ref } from "./policy.js";

const HoldId = z.string().regex(/^hld_[A-Za-z0-9]{24}$/);
const keyed = { idempotencyKey: IdempotencyKey, description: z.string().max(200).optional() };
const usage = { ...keyed, kind: z.literal("usage"), meter: MeterKey, quantity: MeterQuantity.optional() };
const hold = {
  ...keyed,
  kind: z.literal("hold"),
  meter: MeterKey.optional(),
  ttlSeconds: z.int().min(HOLD_MIN_TTL_SECONDS).max(HOLD_MAX_TTL_SECONDS).default(HOLD_DEFAULT_TTL_SECONDS),
};
const capture = {
  ...keyed,
  kind: z.literal("capture"),
  holdId: HoldId,
  meter: MeterKey.optional(),
  quantity: MeterQuantity.optional(),
  final: z.boolean().default(false),
};

// Keep credits and micros distinct, as Billing does when recording a request.
// Defaults are applied before computing the binding and the original fingerprint.
export const MeterAction = z.union([
  z.strictObject({ ...usage, micros: PositiveMicros }),
  z.strictObject({ ...usage, credits: PositiveCredits }),
  z.strictObject({ ...hold, micros: PositiveMicros }),
  z.strictObject({ ...hold, credits: PositiveCredits }),
  z.strictObject({ ...capture, micros: PositiveMicros }),
  z.strictObject({ ...capture, credits: PositiveCredits }),
  z.strictObject({ kind: z.literal("release"), holdId: HoldId }),
]);
export type MeterAction = z.input<typeof MeterAction>;

export const MeterRequest = z.strictObject({
  meterVersion: z.literal(1),
  appId: AppId,
  orgId: z.string().min(1).max(200),
  /** Verified by the product. A release or capture must name the original agent too. */
  agentId: AgentId.nullable(),
  action: MeterAction,
});
export type MeterRequest = z.output<typeof MeterRequest>;

/** Bind an observation to the complete normalized request. This is not authentication. */
export function meterBinding(request: MeterRequest): Promise<string> {
  return argumentsHash(["admetos.meter.v1", MeterRequest.parse(request)]);
}

export const MeterHold = Hold.strict()
  .extend({
    id: HoldId,
    amountMicros: PositiveMicros,
    capturedMicros: Micros,
    remainingMicros: Micros,
    meter: MeterKey.nullable(),
    agentId: AgentId.nullable(),
  })
  .refine(
    (h) =>
      h.capturedMicros <= h.amountMicros &&
      (h.state === "open"
        ? h.remainingMicros > 0 && h.remainingMicros + h.capturedMicros === h.amountMicros
        : h.remainingMicros === 0 &&
          (h.state === "captured" ? h.capturedMicros > 0 : h.capturedMicros < h.amountMicros))
  );
export type MeterHold = z.infer<typeof MeterHold>;

/** Positive amount debited. No balance, other spending, free text or payment instructions. */
export const MeterEntry = z.strictObject({
  id: z.string().regex(/^led_[A-Za-z0-9]{24}$/),
  micros: PositiveMicros,
  at: z.iso.datetime({ offset: true }),
  agentId: AgentId.nullable(),
  meter: MeterKey.nullable(),
  quantity: MeterQuantity.nullable(),
  holdId: HoldId.nullable(),
});
export type MeterEntry = z.infer<typeof MeterEntry>;

export const MeterRecord = z.discriminatedUnion("kind", [
  z.strictObject({ state: z.literal("recorded"), kind: z.literal("usage"), entry: MeterEntry }),
  z.strictObject({ state: z.literal("recorded"), kind: z.literal("hold"), hold: MeterHold }),
  z.strictObject({ state: z.literal("recorded"), kind: z.literal("capture"), entry: MeterEntry, hold: MeterHold }),
]);
export type MeterRecord = z.infer<typeof MeterRecord>;
export const MeterObservation = z.union([
  MeterRecord,
  z.strictObject({ state: z.literal("unseen") }),
  z.strictObject({ state: z.literal("conflict") }),
  // Release has no key. A state read can establish what is held, never who closed the hold.
  z.strictObject({ state: z.literal("current"), hold: MeterHold }),
]);
export type MeterObservation = z.infer<typeof MeterObservation>;
export const MeterReply = z.strictObject({
  meterVersion: z.literal(1),
  binding: Sha256Ref,
  observation: MeterObservation,
});
export type MeterReply = z.infer<typeof MeterReply>;

/** A refusal on this one submission. It does not reserve a key against future use. */
export const MeterRefusal = z.strictObject({
  meterVersion: z.literal(1),
  binding: Sha256Ref,
  error: z.enum([
    "insufficient_funds",
    "over_per_action_cap",
    "budget_exceeded",
    "idempotency_conflict",
    "hold_not_open",
    "hold_expired",
    "over_hold",
  ]),
});
export type MeterRefusal = z.infer<typeof MeterRefusal>;

/** Refuse misrouted replies, including an error for a different action or status. */
export function meterRefusalMatches(action: MeterAction, error: MeterRefusal["error"], status: number): boolean {
  switch (error) {
    case "insufficient_funds":
      return status === 402 && (action.kind === "usage" || action.kind === "hold");
    case "over_per_action_cap":
    case "budget_exceeded":
      return status === 403 && (action.kind === "usage" || action.kind === "hold");
    case "idempotency_conflict":
      return status === 409 && action.kind !== "release";
    case "hold_not_open":
      return status === 409 && (action.kind === "capture" || action.kind === "release");
    case "hold_expired":
    case "over_hold":
      return status === 409 && action.kind === "capture";
  }
}

/** Validate after parsing both envelopes and checking the binding. */
export function meterMatches(request: MeterRequest, result: MeterObservation): boolean {
  const { agentId, action: a } = request;
  if ("hold" in result && result.hold.agentId !== agentId) return false;
  if (a.kind === "release") return result.state === "current" && result.hold.id === a.holdId;
  if (result.state === "unseen" || result.state === "conflict") return true;
  if (result.state !== "recorded" || a.kind !== result.kind) return false;
  const amount = amountMicros(a);
  if (a.kind === "hold")
    return result.kind === "hold" && result.hold.amountMicros === amount && result.hold.meter === (a.meter ?? null);
  if (
    result.kind === "hold" ||
    result.entry.micros !== amount ||
    result.entry.agentId !== agentId ||
    result.entry.quantity !== (a.quantity ?? null)
  )
    return false;
  if (a.kind === "usage")
    return result.kind === "usage" && result.entry.holdId === null && result.entry.meter === a.meter;
  return (
    result.kind === "capture" &&
    result.hold.id === a.holdId &&
    result.entry.holdId === a.holdId &&
    result.entry.meter === (a.meter ?? result.hold.meter) &&
    result.hold.capturedMicros >= amount &&
    (!a.final || result.hold.state === "captured")
  );
}
