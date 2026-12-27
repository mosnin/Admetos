import type { EventEnvelope } from "@admetos/contracts";
import { checkWorkspace, parseUrn, type RecordAddress } from "@admetos/contracts/placement";
import type { OwnerAlarms } from "./alarms.js";
import { address } from "./geometry.js";
import { freezeJson } from "./json.js";
import { storeKey, type AtomicStore, type Transaction } from "./storage.js";

/** Every transport for a logical consumer must choose the same durable
 * owner. Use the record's existing address when the event names a URN.
 * Opaque subjects remain opaque. Subjectless events use their stable id. */
export type InboxAddress =
  | ({ readonly kind: "record" } & RecordAddress)
  | { readonly kind: "subject"; readonly orgId: string; readonly subject: string }
  | { readonly kind: "event"; readonly orgId: string; readonly eventId: string };

export interface InboxOwner {
  store: AtomicStore;
  alarms?: Pick<OwnerAlarms, "protect">;
}

export interface InboxRouter {
  /** Trusted, synchronous resolution after event validation. May refuse by throwing. */
  ownerFor(target: InboxAddress): InboxOwner;
}

function destination(event: EventEnvelope): InboxAddress {
  const { orgid: orgId, subject } = event;
  checkWorkspace(orgId);
  if (subject === undefined) return Object.freeze({ kind: "event", orgId, eventId: event.id });
  return parseUrn(subject)
    ? Object.freeze({ kind: "record", ...address(orgId, subject) })
    : Object.freeze({ kind: "subject", orgId, subject });
}

/** A promise returned from a synchronous extension is never awaited in a
 * transaction. Observe rejection and force the enclosing store to abort. */
export function synchronous<T>(value: T): T {
  if (value && typeof (value as { then?: unknown }).then === "function") {
    void Promise.resolve(value).catch(() => {});
    throw new TypeError("Inbox work must finish synchronously");
  }
  return value;
}

function checked(owner: InboxOwner): InboxOwner {
  if (typeof owner?.store?.transaction !== "function" ||
      (owner.alarms !== undefined && typeof owner.alarms?.protect !== "function")) {
    throw new TypeError("Expected one transactional owner and optional owner alarms");
  }
  return { store: owner.store, alarms: owner.alarms };
}

export function locateInbox(options: InboxOwner | InboxRouter): (event: EventEnvelope) => InboxOwner {
  if ("ownerFor" in options) {
    if ("store" in options || "alarms" in options || typeof options.ownerFor !== "function") throw new TypeError("Choose one inbox placement");
    const { ownerFor } = options;
    return event => checked(synchronous(ownerFor(destination(event))));
  }
  const owner = checked(options);
  return () => owner;
}

export type Reduction = "applied" | "duplicate" | "conflict" | "withdrawn";

/** A marker belongs to the logical reduction, across webhook secrets,
 * lease renewals and consumer recreation. Hash the authenticated original
 * before normalization. Only a new event reaches the reducer. */
export function reduceEvent(
  tx: Transaction,
  appId: string,
  consumer: string,
  event: EventEnvelope,
  digest: string,
  allowed: () => boolean,
  apply: (tx: Transaction, event: EventEnvelope) => void,
  signal: AbortSignal,
): Reduction {
  signal.throwIfAborted();
  const row = storeKey("inbox", appId, consumer, event.orgid, event.id);
  const seen = tx.get(row);
  if (seen !== undefined) return seen === digest ? "duplicate" : "conflict";
  if (!allowed()) return "withdrawn";
  synchronous(apply(tx, freezeJson(event)));
  signal.throwIfAborted();
  tx.put(row, digest);
  return "applied";
}
