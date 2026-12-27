import type { AdmissionPort } from "./app.js";
import type { Admission, AdmissionReservation, RecordAddress } from "./geometry.js";
import { positive, rangeDirectory, type RangePartition } from "./range-map.js";

/** One private application-wide concurrency allowance. This is not a storage revision. */
export interface RangeBudget {
  readonly revision: number;
  readonly partition: RangePartition;
  /** One per position. Zero closes a position to new calls. */
  readonly limits: readonly number[];
}

export type RangeRegroup =
  | { readonly kind: "applied"; readonly revision: number; readonly charged: number }
  | { readonly kind: "hold"; readonly revision: number; readonly reason: "revision" | "capacity" | "retired" };

export interface RangeGate extends AdmissionPort {
  readonly appId: string;
  readonly budget: RangeBudget;
  /** Synchronous replacement. All assigned addresses must fit together. */
  regroup(expectedRevision: number, next: RangeBudget): RangeRegroup;
  /** Stop new reservations on this instance. Existing reservations can finish. The base may be shared. */
  retire(): void;
  /** Private snapshot. Never publish occupancy or bounds in a caller-facing refusal. */
  stats(): {
    phase: "live" | "draining" | "retired";
    revision: number;
    active: number;
    pending: number;
    identified: number;
    charged: number;
    byPosition: readonly number[];
  };
}

function open(input: RangeBudget) {
  const { revision, partition, limits } = input;
  const directory = rangeDirectory(partition);
  if (directory.partition.prefix !== "" || !positive(revision) ||
      !Array.isArray(limits) || limits.length !== directory.size) {
    throw new TypeError("Expected a complete application range budget");
  }
  const values: number[] = [];
  for (let i = 0; i < directory.size; i++) {
    const value = limits[i];
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Invalid range concurrency limit");
    values.push(value);
  }
  const budget = Object.freeze({ revision, partition: directory.partition, limits: Object.freeze(values) });
  return { budget, directory, charges: new Float64Array(directory.size) };
}

type Charge = { point: RecordAddress; index: number };

/**
 * A local ceiling in addition to an existing service, workspace and cell gate.
 * Supply this as the application's admission port. The caller still releases
 * in finally. No ticket or subject history survives release.
 */
export function rangeAdmission(base: AdmissionPort, initial: RangeBudget): RangeGate {
  let active = 0, pending = 0, closing = false;
  let current = open(initial);
  const appId = current.budget.partition.appId;
  if (typeof base.prepare !== "function" || (base.appId !== undefined && base.appId !== appId)) {
    throw new TypeError("Expected the application's admission port");
  }
  const assigned = new Set<Charge>();
  function prepare(): AdmissionReservation | undefined {
    if (closing) return;
    const slot = base.prepare();
    if (!slot) return;
    active++;
    pending++;
    let held = true;
    let workspace: string | undefined;
    let charge: Charge | undefined;
    const release = () => {
      if (!held) return;
      held = false;
      active--;
      if (workspace === undefined) pending--;
      if (charge) {
        current.charges[charge.index]! -= 1;
        assigned.delete(charge);
        charge = undefined;
      }
      workspace = undefined;
      slot.release();
    };
    return Object.freeze<AdmissionReservation>({
      identify(orgId) {
        if (!held || workspace !== undefined) throw new Error("Reservation cannot change workspace");
        try {
          if (!slot.identify(orgId)) { release(); return false; }
          workspace = orgId;
          pending--;
          return true;
        } catch (error) { release(); throw error; }
      },
      enter(subject): Admission {
        if (!held || workspace === undefined || charge) throw new Error("Expected an identified, unrouted reservation");
        try {
          const ticket = slot.enter(subject);
          if (!ticket.ok) { release(); return ticket; }
          const { orgId, home, subject: key } = ticket.route;
          if (orgId !== workspace || key !== subject) throw new TypeError("Unexpected admission ticket");
          const point = { orgId, home, subject };
          const index = current.directory.locate(point);
          if (current.charges[index]! >= current.budget.limits[index]!) {
            release();
            return { ok: false, reason: "cell" };
          }
          charge = { point, index };
          assigned.add(charge);
          current.charges[index]! += 1;
          return { ok: true, route: ticket.route, release };
        } catch (error) { release(); throw error; }
      },
      release,
    });
  }
  return Object.freeze<RangeGate>({
    appId, prepare,
    get budget() { return current.budget; },
    retire() { closing = true; },
    regroup(expectedRevision, next) {
      const { revision } = current.budget;
      if (closing) return { kind: "hold", revision, reason: "retired" };
      if (expectedRevision !== revision) return { kind: "hold", revision, reason: "revision" };
      const proposed = open(next);
      // Compare the copied revision. A host-supplied property may change
      // while reading the proposed configuration.
      if (closing) return { kind: "hold", revision: current.budget.revision, reason: "retired" };
      if (current.budget.revision !== revision || proposed.budget.revision <= revision) {
        return { kind: "hold", revision: current.budget.revision, reason: "revision" };
      }
      if (proposed.budget.partition.appId !== appId) throw new TypeError("Range budget belongs to another application");
      // Keep the live positions and counters intact until every charge fits.
      const indexes = new Uint32Array(assigned.size);
      let i = 0;
      for (const entry of assigned) {
        const index = proposed.directory.locate(entry.point);
        proposed.charges[index]! += 1;
        if (proposed.charges[index]! > proposed.budget.limits[index]!) {
          return { kind: "hold", revision, reason: "capacity" };
        }
        indexes[i++] = index;
      }
      i = 0;
      for (const entry of assigned) entry.index = indexes[i++]!;
      current = proposed;
      return { kind: "applied", revision: proposed.budget.revision, charged: assigned.size };
    },
    stats() {
      return { phase: !closing ? "live" : active ? "draining" : "retired",
        revision: current.budget.revision, active, pending, identified: active - pending - assigned.size,
        charged: assigned.size, byPosition: Object.freeze(Array.from(current.charges)) };
    },
  });
}
