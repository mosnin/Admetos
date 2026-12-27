import { HOME_BITS, homeOf } from "@admetos/contracts/placement";
import type { AdmissionPort } from "./app.js";
import type { Admission, AdmissionReservation } from "./geometry.js";

export interface PrefixPressure {
  /** Accepted target placements, including those already released. */
  accepted: number;
  /** Busy at the placement step, including an exact range limit. */
  refused: number;
  /** Accepted placements that have yet to release. */
  active: number;
  /** Highest simultaneous active placements at this prefix. */
  peak: number;
}

export interface AdmissionPressure {
  readonly depth: number;
  readonly offered: number;
  /** No initial slot. Includes a retired base gate. */
  readonly totalDenied: number;
  /** Stopped at the verified workspace check. */
  readonly workspaceDenied: number;
  /** Finished without placing a target or a known capacity refusal. */
  readonly unplaced: number;
  /** Reserved, awaiting a placement or release. */
  readonly pending: number;
  /** All live slots, including pending work. */
  readonly active: number;
  readonly peak: number;
  /** Private, ordered by numerical prefix. Never attach these positions to metric labels. */
  readonly cells: readonly Readonly<PrefixPressure>[];
}

/**
 * Wrap a trusted admission gate. Keep the original gate for changes to the active layout.
 * The independent measurement cut is fixed. It has 2^depth leaves, at most 4,096.
 * Snapshots can coarsen the cut, including each real joint peak, without retaining a trace.
 * Use one long-lived wrapper per gate and route every measured offer through it.
 */
export function measureAdmission(base: AdmissionPort, depth = 0): AdmissionPort & {
  snapshot(bits?: number): AdmissionPressure;
} {
  if (!base || typeof base.prepare !== "function" || !Number.isInteger(depth) || depth < 0 || depth > 12) {
    throw new TypeError("Expected one admission port and a measurement depth from 0 to 12");
  }
  const size = 2 ** depth;
  const accepted = new Float64Array(size);
  const refused = new Float64Array(size);
  // Include the ancestors to observe peaks in real time. Sibling peaks need not coincide.
  const active = new Float64Array(2 * size);
  const peaks = new Float64Array(2 * size);
  let offered = 0, totalDenied = 0, workspaceDenied = 0, unplaced = 0, pending = 0, peak = 0;

  function snapshot(bits = depth): AdmissionPressure {
    if (!Number.isInteger(bits) || bits < 0 || bits > depth) throw new RangeError("Unknown observation depth");
    const n = 2 ** bits, stride = size / n;
    const cells = Array.from({ length: n }, (_, i) => {
      let a = 0, b = 0;
      for (let j = i * stride; j < (i + 1) * stride; j++) {
        a += accepted[j]!;
        b += refused[j]!;
      }
      return Object.freeze({ accepted: a, refused: b, active: active[n + i]!, peak: peaks[n + i]! });
    });
    return Object.freeze({ depth: bits, offered, totalDenied, workspaceDenied, unplaced, pending,
      active: pending + active[1]!, peak, cells: Object.freeze(cells) });
  }

  function prepare(): AdmissionReservation | undefined {
    offered++;
    let slot: AdmissionReservation | undefined;
    try { slot = base.prepare(); } catch (error) { unplaced++; throw error; }
    if (!slot) { totalDenied++; return; }
    pending++;
    peak = Math.max(peak, pending + active[1]!);
    let held = true, assigned = 0, classified = false;
    let workspace: string | undefined;
    function release() {
      if (!held) return;
      held = false;
      workspace = undefined;
      if (!classified) unplaced++;
      if (!assigned) pending--;
      for (let n = assigned; n; n >>>= 1) active[n]! -= 1;
      slot!.release();
    }
    return Object.freeze<AdmissionReservation>({
      identify(orgId) {
        if (!held || workspace !== undefined) throw new Error("Expected an unidentified reservation");
        try {
          if (!slot.identify(orgId)) {
            workspaceDenied++;
            classified = true;
            release();
            return false;
          }
          workspace = orgId;
          return true;
        } catch (error) { release(); throw error; }
      },
      enter(subject): Admission {
        if (!held || workspace === undefined || classified) throw new Error("Expected an identified reservation");
        try {
          const ticket = slot.enter(subject);
          if (!ticket.ok) {
            // Even a rejected placement has a target. A custom gate may refuse malformed
            // subjects. Count those as unplaced without changing the actual answer.
            try {
              const index = homeOf(workspace, subject) >>> (HOME_BITS - depth);
              refused[index]! += 1;
              classified = true;
            } catch { /* no verified placement */ }
            release();
            return ticket;
          }
          const index = ticket.route.home >>> (HOME_BITS - depth);
          classified = true;
          assigned = size + index;
          pending--;
          accepted[index]! += 1;
          for (let n = assigned; n; n >>>= 1) {
            active[n]! += 1;
            peaks[n] = Math.max(peaks[n]!, active[n]!);
          }
          return { ok: true, route: ticket.route, release };
        } catch (error) { release(); throw error; }
      },
      release,
    });
  }
  return Object.freeze({ ...(base.appId !== undefined ? { appId: base.appId } : {}), prepare, snapshot });
}
