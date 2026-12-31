import { addTiers, emptyTiers, type TurnOutcome } from "@admetos/contracts";
import type { EffectEntry, EffectState, PendingWake, ResidentRecord, ResidentStore, TurnRecord, WakeKind } from "./ports.js";

/** The oldest excess wakes are dropped first. */
export const MAX_PENDING = 16;

/** The same pure transitions back both resident stores. No model, wallet, bus or clock inside a retryable transaction. */
export type Change =
  | { kind: "claim"; turn: TurnRecord; resident: ResidentRecord; expected: number }
  | { kind: "progress"; turn: TurnRecord }
  | { kind: "effect"; next: EffectEntry; from: EffectState | null; toolCalls?: number }
  | { kind: "settle"; turn: TurnRecord; outcome: TurnOutcome; now: number; recovery: boolean; retry?: readonly PendingWake[] };

type Writes = { resident?: ResidentRecord; turn?: TurnRecord; effect?: EffectEntry; dropped?: WakeKind[] };
export function keys(change: Change) {
  return change.kind === "effect"
    ? { resident: change.next.resident, turn: change.next.turn }
    : { resident: change.turn.resident, turn: change.turn.id };
}
export function effectKeyFor(change: Change, turn?: TurnRecord) {
  if (change.kind === "effect") return change.next.key;
  return change.kind === "settle" ? turn?.sending : undefined;
}

/**
 * A paid step is claimed exactly once within the running turn. Persist the
 * provider's reported usage before asking Billing to capture it. An older
 * local copy must never remove a pending call or skip a capture on recovery.
 */
function meterProgress(current: ResidentRecord, saved: TurnRecord | undefined, next: TurnRecord): boolean {
  const a = saved?.meter, b = next.meter;
  if (!b) return !a;
  if (!saved || !saved.holdId || saved.holdId !== next.holdId || saved.sending) return false;
  if (b.phase === "calling") {
    return (!a || a.phase === "accounted") && current.state === "active" && current.epoch === saved.epoch &&
      current.governAgentId === b.agentId && b.key !== a?.key && saved.steps === next.steps && saved.micros === next.micros &&
      (b.key === `turn:${saved.id}:step:${saved.steps}` || b.key === `turn:${saved.id}:reflect`);
  }
  if (!a || a.key !== b.key || a.agentId !== b.agentId || !Number.isSafeInteger(b.micros) || b.micros < 0) return false;
  if (a.phase === "calling") {
    return next.steps === saved.steps + 1 && next.micros === saved.micros + b.micros &&
      b.phase === (b.micros > 0 ? "capturing" : "accounted");
  }
  // A later BYOK step can advance the step count without an Admetos debit.
  return b.phase === "accounted" && a.micros === b.micros && next.micros === saved.micros &&
    (a.phase === "accounted" || next.steps === saved.steps);
}

/** Read and apply the returned rows atomically or leave all rows unchanged. */
export function decide(
  change: Change, current: ResidentRecord | undefined, saved: TurnRecord | undefined, entry: EffectEntry | undefined,
): Writes | null {
  const { resident, turn } = keys(change);
  if (!current || current.id !== resident) return null;
  if (change.kind === "claim") {
    const { resident: next, turn: initial, expected } = change;
    if (saved || current.running || current.state !== "active" || current.version !== expected ||
        next.version !== expected + 1 || next.id !== current.id || next.org !== current.org || next.epoch !== current.epoch ||
        next.running?.turn !== turn || next.running.startedAt !== initial.startedAt || initial.state !== "running" ||
        initial.org !== current.org || initial.epoch !== current.epoch || initial.specHash !== current.specHash || initial.sending || initial.hasEffects || initial.meter) return null;
    return { resident: next, turn: { ...initial, ledgerVersion: 1 } };
  }
  if (current.running?.turn !== turn || (saved && (saved.state !== "running" || saved.resident !== resident ||
      saved.id !== turn || saved.org !== current.org || saved.startedAt !== current.running.startedAt))) return null;
  if (change.kind === "progress") {
    const update = change.turn;
    if (!meterProgress(current, saved, update)) return null;
    if (update.state !== "running" || update.org !== current.org || update.startedAt !== current.running.startedAt ||
        (saved && (saved.steps > update.steps || saved.micros > update.micros || saved.toolCalls > update.toolCalls ||
                   saved.epoch !== update.epoch))) return null;
    const { sending: _pointer, ledgerVersion: _version, hasEffects: _effects, ...rest } = update;
    return { turn: {
      ...rest, ...(saved?.ledgerVersion && { ledgerVersion: saved.ledgerVersion }),
      ...(saved?.sending && { sending: saved.sending }),
      ...(saved?.hasEffects && { hasEffects: true }),
    } };
  }
  if (!saved) return null;
  if (change.kind === "effect") {
    if (saved.meter && saved.meter.phase !== "accounted") return null;
    const { next, from, toolCalls = saved.toolCalls } = change;
    if ((entry?.state ?? null) !== from || toolCalls < saved.toolCalls || !Number.isSafeInteger(toolCalls)) return null;
    if (from === null) {
      if (current.state !== "active" || current.epoch !== saved.epoch || saved.sending ||
          (next.state !== "sending" && next.state !== "proposed")) return null;
      const updated: TurnRecord = { ...saved, toolCalls, hasEffects: true };
      if (next.state === "sending") updated.sending = next.key;
      return { turn: updated, effect: next };
    }
    if (!entry || from !== "sending" || next.state === "sending" || next.state === "proposed" ||
        entry.key !== next.key || entry.turn !== turn || entry.resident !== resident ||
        entry.n !== next.n || entry.tool !== next.tool || (saved.ledgerVersion && saved.sending !== next.key)) return null;
    const { sending: _released, ...updated } = saved;
    return { turn: updated, effect: next };
  }

  // Never add usage from the stale local copy in a recovery. For an ordinary finish,
  // use the host's final counts, including host-only operations since the last step.
  const { now, recovery, outcome } = change;
  const base = recovery ? saved : change.turn;
  if (base.epoch !== saved.epoch || base.org !== saved.org || base.startedAt !== saved.startedAt ||
      base.steps < saved.steps || base.micros < saved.micros || base.toolCalls < saved.toolCalls) return null;
  const ended: TurnRecord & { state: TurnOutcome } = { ...base, state: outcome, endedAt: now };
  if (recovery) {
    ended.note = "the host stopped during the turn; calls it may have made are not repeated";
    ended.state = "indeterminate";
  }
  if (saved.meter) {
    ended.meter = saved.meter;
    ended.holdId = saved.holdId;
    if (saved.meter.phase !== "accounted") {
      ended.state = "indeterminate";
      ended.note = saved.meter.phase === "calling"
        ? "the provider may have started work. Check its receipt before taking further action"
        : "the provider reported usage. Check the charge receipt before settling this hold";
    }
  } else {
    delete ended.meter;
  }
  if (saved.ledgerVersion) ended.ledgerVersion = saved.ledgerVersion;
  if (saved.hasEffects) ended.hasEffects = true;
  delete ended.sending;
  let effect: EffectEntry | undefined;
  if (saved.sending) {
    if (!entry || entry.state !== "sending" || entry.key !== saved.sending ||
        entry.turn !== turn || entry.resident !== resident) throw new Error("Missing current resident effect");
    effect = { ...entry, state: "indeterminate", at: now };
    ended.state = "indeterminate";
  }
  const after: ResidentRecord = {
    ...current,
    turnsToday: current.turnsToday + (ended.state === "resting" ? 0 : 1),
    microsToday: current.microsToday + ended.micros,
    microsMonth: current.microsMonth + ended.micros,
    recent: [...current.recent, ended.state].slice(-10),
    lastActiveAt: now,
    version: current.version + 1,
    ...(ended.tiers ? { tiersToday: addTiers(current.tiersToday ?? emptyTiers(), ended.tiers) } : {}),
  };
  delete after.running;
  const { retry } = change;
  let dropped: WakeKind[] | undefined;
  if (ended.state === "failed" && saved.ledgerVersion === 1 && !saved.hasEffects && !saved.meter && retry?.length &&
      !retry[0]!.retried && current.state === "active" && current.epoch === saved.epoch) {
    // The host supplies the claimed wake inputs. Verify that they correspond to the saved turn.
    if (retry.length !== saved.wakes?.length ||
        retry.some((w, i) => w.key !== saved.wakes![i]!.key || w.kind !== saved.wakes![i]!.kind)) {
      throw new Error("Mismatched resident wakes");
    }
    const queue = [...retry.map(w => ({ ...w, retried: true })), ...current.pending];
    after.pending = queue.slice(-MAX_PENDING);
    dropped = queue.slice(0, -MAX_PENDING).map(w => w.kind);
    ended.note = `${ended.note ?? "the turn failed"}. Its wakes were returned to the queue.`;
  }
  return { resident: after, turn: ended, effect, dropped };
}

export function turnWriter(write: (change: Change) => Promise<Writes | null>):
  Pick<ResidentStore, "claimTurn" | "putTurn" | "settleTurn" | "casEffect"> {
  return {
    claimTurn: async (resident, expected, turn) => !!await write({ kind: "claim", resident, expected, turn }),
    putTurn: async turn => !!await write({ kind: "progress", turn }),
    casEffect: async (next, from, toolCalls) => !!await write({ kind: "effect", next, from, toolCalls }),
    async settleTurn(turn, outcome, now, recovery, retry) {
      const rows = await write({ kind: "settle", turn, outcome, now, recovery, retry });
      return rows?.resident && rows.turn ? { resident: rows.resident, turn: rows.turn, dropped: rows.dropped } : null;
    },
  };
}
