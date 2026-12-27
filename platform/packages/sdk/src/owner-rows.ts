import { EventEnvelope, GrantRevision, OperationKey, PreparedOperationKey, parseUrn, type OwnerBinding } from "@admetos/contracts";
import { erasures, personReceipts } from "./erasure.js";
import { HOME_BITS, homeOf } from "./geometry.js";
import { retirementQueue } from "./retirement.js";
import { Installation, Membership, Operation, Retirement, Stored } from "./local-rows.js";
import { deadQueue, pendingQueue, type QueueEntry } from "./queue.js";
import { storeKey, type Schedule, type Transaction } from "./storage.js";

export type Destination = "left" | "right" | "shared";

function requireRow(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unexpected row or schedule in dedicated record owner");
}

export function homeBits(appId: string, org: string, subject: string) {
  if (parseUrn(subject)?.app !== appId) throw new Error("Unexpected application for record");
  return homeOf(org, subject).toString(2).padStart(HOME_BITS, "0");
}

/** Closed set of keys. Adding a new row type requires a migration decision. */
export function classify(
  { appId, prefix }: OwnerBinding, key: string, value?: string, schedule?: Schedule, moving = false,
): Destination {
  const parts: unknown = JSON.parse(key);
  requireRow(Array.isArray(parts) && parts[0] === "admetos" && parts[1] === 1 &&
    parts.slice(2).every((s) => typeof s === "string" && s.length > 0) && JSON.stringify(parts) === key);
  const [, , kind, a, b, c, d, operation] = parts;
  const length = parts.length;
  const at = (queue?: string, time?: number) => {
    requireRow(schedule?.queue === queue && schedule?.at === time);
  };
  const side = (org: string, subject: string): Destination => {
    const bits = homeBits(appId, org, subject);
    if (!bits.startsWith(prefix)) throw new Error("Record belongs to another physical owner");
    return bits[prefix.length] === "1" ? "right" : "left";
  };
  switch (kind) {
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
      // The event key contains no subject. Validate its owner on every put and during subdivision.
      if (value === undefined) { requireRow(!moving); return "shared"; }
      const row = JSON.parse(value) as QueueEntry;
      const event = EventEnvelope.parse(row.event);
      GrantRevision.parse(row.grant);
      const { delivery } = row;
      requireRow(event.subject && event.id === c && event.orgid === b && event.source === "adm://" + appId &&
        event.idempotencykey === "sdk." + c && event.actortype === "system" && event.actorid === appId &&
        Number.isSafeInteger(delivery.attempts) && delivery.attempts >= 0);
      if (moving && delivery.claimId !== undefined) throw new Error("Drain outstanding delivery claims before splitting");
      if (delivery.status === "pending") at(pendingQueue(appId), delivery.nextAttemptAt);
      else {
        requireRow(delivery.status === "dead" && delivery.attempts >= 1);
        at(deadQueue(appId, b), delivery.deadAt);
      }
      return side(b, event.subject);
    }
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

export function guard(binding: OwnerBinding, tx: Transaction): Transaction {
  return {
    get(key) { classify(binding, key); return tx.get(key); },
    put(key, value, schedule) {
      classify(binding, key, value, schedule);
      tx.put(key, value, schedule);
    },
    delete(key) { classify(binding, key); tx.delete(key); },
    due(queue, through, limit, after) { return tx.due(queue, through, limit, after); },
  };
}
