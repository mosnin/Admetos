/**
 * Optional product API. The existing wallet is the only writer. Observations
 * use the same parsed body and keyed row as the legacy routes. They never
 * charge, release, sweep expired holds or open a payment challenge.
 */
import {
  amountMicros,
  UsageRequest,
  HoldRequest,
  CaptureRequest,
  type LedgerEntry,
  type Hold,
} from "@admetos/contracts";
import {
  MeterReply,
  meterBinding,
  meterMatches,
  type MeterRequest,
  type MeterObservation,
  type MeterEntry,
} from "@admetos/contracts/meter";
import {
  prior,
  fingerprint,
  readEntry,
  readHold,
  toEntry,
  toHold,
  charge,
  placeHold,
  capture,
  release,
  type Outcome,
  type Principal,
} from "./wallet.js";

const missing: Outcome<never> = { ok: false, status: 404, error: "not_found", message: "No matching hold" };
const found = (value: MeterObservation): Outcome<MeterObservation> => ({
  ok: true,
  status: 200,
  replayed: false,
  value,
});

function operation(request: MeterRequest) {
  const action = request.action;
  const actor = request.agentId === null ? {} : { agentId: request.agentId };
  // Parse just as the existing routes do, including their defaults. In
  // particular the stored capture body contains no agent id or hold id.
  switch (action.kind) {
    case "usage":
      return { kind: action.kind, route: "usage", body: UsageRequest.parse({ ...action, ...actor }) } as const;
    case "hold":
      return { kind: action.kind, route: "hold", body: HoldRequest.parse({ ...action, ...actor }) } as const;
    case "capture":
      return {
        kind: action.kind,
        holdId: action.holdId,
        route: "capture:" + action.holdId,
        body: CaptureRequest.parse(action),
      } as const;
    case "release":
      return action;
  }
}
type Op = ReturnType<typeof operation>;

function entry(p: Principal, e: LedgerEntry, kind: "usage" | "capture"): MeterEntry {
  if (e.app !== p.app || e.kind !== kind || e.heldMicros !== (kind === "usage" ? 0 : e.amountMicros)) {
    throw new Error("Inconsistent debit");
  }
  const { id, agentId, meter, quantity, holdId, at } = e;
  return { id, agentId, meter, quantity, holdId, at, micros: -e.amountMicros };
}

async function holdFor(db: D1Database, p: Principal, id: string): Promise<Hold | null> {
  const row = await readHold(db, p, id);
  return row ? toHold(row) : null;
}

async function inspect(
  db: D1Database,
  p: Principal,
  agentId: string | null,
  op: Op
): Promise<Outcome<MeterObservation>> {
  if (op.kind === "release") {
    const hold = await holdFor(db, p, op.holdId);
    return hold && hold.agentId === agentId ? found({ state: "current", hold }) : missing;
  }
  const old = await prior(db, p, op.body.idempotencyKey, op.route, fingerprint(op.route, op.body));
  if (old.kind === "none") return found({ state: "unseen" });
  if (old.kind === "conflict") return found({ state: "conflict" });
  if (op.kind === "hold") {
    const hold = await holdFor(db, p, old.resultId);
    if (!hold) throw new Error("Missing recorded hold");
    return found({ state: "recorded", kind: "hold", hold });
  }
  const line = await readEntry(db, p.orgId, old.resultId);
  if (!line) throw new Error("Missing meter entry");
  const detail = entry(p, toEntry(line), op.kind);
  if (detail.agentId !== agentId) return found({ state: "conflict" });
  if (op.kind === "usage") return found({ state: "recorded", kind: "usage", entry: detail });
  // This view may advance independently. Only the ledger id identifies
  // the capture under this key, even if the hold has since been released.
  const hold = await holdFor(db, p, op.holdId);
  if (!hold) throw new Error("Missing capture hold");
  return found({ state: "recorded", kind: "capture", entry: detail, hold });
}

async function submit(
  db: D1Database,
  p: Principal,
  agentId: string | null,
  op: Op,
  clock: () => number
): Promise<Outcome<MeterObservation>> {
  if (op.kind === "usage") {
    const body = op.body;
    const out = await charge(db, p, { ...body, micros: amountMicros(body), body }, clock());
    return out.ok ? { ...out, value: { state: "recorded", kind: "usage", entry: entry(p, out.value, "usage") } } : out;
  }
  if (op.kind === "hold") {
    const body = op.body;
    const out = await placeHold(db, p, { ...body, micros: amountMicros(body), body }, clock());
    return out.ok ? { ...out, value: { state: "recorded", kind: "hold", hold: out.value } } : out;
  }
  // A hold's agent cannot change. Reuse the wallet's guarded transaction
  // for all moving state, including any concurrent capture and expiry.
  const hold = await holdFor(db, p, op.holdId);
  if (!hold || hold.agentId !== agentId) return missing;
  if (op.kind === "release") {
    const out = await release(db, p, op.holdId, clock());
    return out.ok ? { ...out, value: { state: "current", hold: out.value } } : out;
  }
  const body = op.body;
  const out = await capture(db, p, op.holdId, { ...body, micros: amountMicros(body), body }, clock());
  return out.ok
    ? {
        ...out,
        value: {
          state: "recorded",
          kind: "capture",
          entry: entry(p, out.value.entry, "capture"),
          hold: out.value.hold,
        },
      }
    : out;
}

export async function serveMeter(
  db: D1Database,
  p: Principal,
  request: MeterRequest,
  mode: "inspect" | "submit",
  clock: () => number
): Promise<Outcome<MeterReply> & { binding: string }> {
  if (p.orgId !== request.orgId || p.app !== request.appId) {
    throw new Error("Different product");
  }
  const op = operation(request);
  const binding = await meterBinding(request);
  const out =
    mode === "inspect" ? await inspect(db, p, request.agentId, op) : await submit(db, p, request.agentId, op, clock);
  if (!out.ok) return { ...out, binding };
  const value = MeterReply.parse({ meterVersion: 1, binding, observation: out.value });
  if (!meterMatches(request, value.observation)) throw new Error("Inconsistent meter binding");
  return { ...out, value, binding };
}
