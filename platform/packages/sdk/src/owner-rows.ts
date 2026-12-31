import { EventEnvelope, GrantRevision, RECORD_VIEW_SCHEMA, recordViewOf, OperationKey, PreparedOperationKey, parseUrn } from "@admetos/contracts";
import { erasures, personReceipts } from "./erasure.js";
import { HOME_BITS, homeOf, type RecordAddress } from "./geometry.js";
import { inside, type WriterBinding } from "./owner-range.js";
import { compare, type RangeBoundary } from "./range-order.js";
import { retirementQueue } from "./retirement.js";
import { ImportWitness, Installation, Membership, Operation, Retirement, Stored, ViewPosition } from "./local-rows.js";
import { deadQueue, pendingQueue, type QueueEntry } from "./queue.js";
import { storeKey, type Schedule, type Transaction } from "./storage.js";

export type Destination = "left" | "right" | "shared";

export interface Migration {
  at?: RangeBoundary;
  record?(point: RecordAddress, side: "left" | "right"): void;
}

function requireRow(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unexpected row or schedule in dedicated record owner");
}

export function homeBits(appId: string, org: string, subject: string) {
  if (parseUrn(subject)?.app !== appId) throw new Error("Unexpected application for record");
  return homeOf(org, subject).toString(2).padStart(HOME_BITS, "0");
}

/** Closed set of keys. Adding a new row type requires a migration decision. */
export function classify(
  binding: WriterBinding, key: string, value?: string, schedule?: Schedule, moving?: Migration, reading = false,
): Destination {
  const { appId, prefix } = binding;
  const parts: unknown = JSON.parse(key);
  requireRow(Array.isArray(parts) && parts[0] === "admetos" && parts[1] === 1 &&
    parts.slice(2).every((s) => typeof s === "string" && s.length > 0) && JSON.stringify(parts) === key);
  const [, , kind, a, b, c, d, operation] = parts;
  const length = parts.length;
  // Event keys alone do not say which record owns the row. Inspect an existing
  // event on read or delete too. All other placement is encoded in the key.
  if (reading && kind !== "event") value = undefined;
  const at = (queue?: string, time?: number) => {
    if (!reading) requireRow(schedule?.queue === queue && schedule?.at === time);
  };
  const side = (org: string, subject: string): Destination => {
    const bits = homeBits(appId, org, subject);
    const point = { home: parseInt(bits, 2), orgId: org, subject };
    if (!bits.startsWith(prefix) || !inside(binding, point)) throw new Error("Record belongs to another physical owner");
    const right = moving?.at ? compare(point, moving.at) >= 0 : bits[prefix.length] === "1";
    const destination = right ? "right" : "left";
    if (kind === "record") moving?.record?.(point, destination);
    return destination;
  };
  switch (kind) {
    case "view":
      requireRow(length === 5);
      at();
      if (value !== undefined) ViewPosition.parse(JSON.parse(value));
      return side(a, b);
    case "record":
      requireRow(length === 6);
      at();
      if (value !== undefined) Stored.parse(JSON.parse(value));
      return side(a, b);
    case "operation":
      requireRow(length === 8 && (c === "agent" || c === "person"));
      OperationKey.parse(operation);
      if (value !== undefined) {
        const { receipt, retireAt } = Operation.parse(JSON.parse(value));
        if (retireAt !== undefined) PreparedOperationKey.parse(operation);
        requireRow(receipt.orgId === a && receipt.subject === b && receipt.principal.kind === c && receipt.principal.id === d);
        if (c === "person") at(personReceipts(appId, a, d), 0);
        else if (retireAt !== undefined) at(retirementQueue(appId), retireAt);
        else at();
      }
      return side(a, b);
    case "receipt-retirement":
      requireRow(length === 8 && c === "person");
      PreparedOperationKey.parse(operation);
      if (value !== undefined) at(retirementQueue(appId), Retirement.parse(JSON.parse(value)).at);
      return side(a, b);
    case "event": {
      requireRow(length === 6 && a === appId);
      // The event key contains no subject. Validate its owner on every put and during movement.
      if (value === undefined) { requireRow(!moving); return "shared"; }
      const row = JSON.parse(value) as QueueEntry;
      const event = EventEnvelope.parse(row.event);
      GrantRevision.parse(row.grant);
      if (event.dataschema === RECORD_VIEW_SCHEMA) requireRow(recordViewOf(event, appId, event.orgid));
      const { delivery } = row;
      requireRow(event.subject && event.id === c && event.orgid === b && event.source === "adm://" + appId &&
        event.idempotencykey === "sdk." + c && event.actortype === "system" && event.actorid === appId &&
        Number.isSafeInteger(delivery.attempts) && delivery.attempts >= 0);
      if (moving && delivery.claimId !== undefined) throw new Error("Drain outstanding delivery claims before moving records");
      if (delivery.status === "pending") at(pendingQueue(appId), delivery.nextAttemptAt);
      else {
        requireRow(delivery.status === "dead" && delivery.attempts >= 1);
        at(deadQueue(appId, b), delivery.deadAt);
      }
      return side(b, event.subject);
    }
    case "record-import":
      requireRow(a === appId && length === 5);
      at();
      if (value !== undefined) ImportWitness.parse(JSON.parse(value));
      return "shared";
    case "installation":
      requireRow(a === appId && length === 5);
      if (value !== undefined) Installation.parse(JSON.parse(value));
      break;
    case "member":
      requireRow(a === appId && length === 6);
      if (value !== undefined) {
        const state = Membership.parse(JSON.parse(value));
        if (schedule) {
          requireRow(state.erased);
          at(erasures(appId), 0);
          return "shared";
        }
      }
      break;
    case "agent":
      requireRow(a === appId && length === 6 && (value === undefined || !!value));
      break;
    case "retired":
      requireRow(a === appId && length === 5 && (value === undefined || value === "retired"));
      break;
    default: throw new Error("Unsupported row in dedicated record owner");
  }
  at();
  return "shared";
}

export const headerKey = storeKey("physical-owner");

export function guard(binding: WriterBinding, tx: Transaction): Transaction {
  function checked(key: string) {
    const value = tx.get(key);
    classify(binding, key, value, undefined, undefined, true);
    return value;
  }
  return {
    get: checked,
    put(key, value, schedule) {
      classify(binding, key, value, schedule);
      tx.put(key, value, schedule);
    },
    delete(key) { checked(key); tx.delete(key); },
    due(queue, through, limit, after) {
      const rows = tx.due(queue, through, limit, after);
      for (const { key, at } of rows) {
        const value = tx.get(key);
        requireRow(value !== undefined);
        classify(binding, key, value, { queue, at });
      }
      return rows;
    },
  };
}
