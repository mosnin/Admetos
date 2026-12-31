import {
  EventEnvelope, newDelivery, type GrantRevision, type DeliveryState,
} from "@admetos/contracts";
import { storeKey, type Transaction } from "./storage.js";

export interface QueueEntry {
  event: EventEnvelope;
  grant: GrantRevision;
  delivery: DeliveryState;
}

export const deliveryKey = (app: string, orgId: string, id: string) => storeKey("event", app, orgId, id);
export const pendingQueue = (app: string) => storeKey("pending", app);
export const deadQueue = (app: string, orgId: string) => storeKey("dead", app, orgId);

export function storeDelivery(tx: Transaction, app: string, row: QueueEntry): void {
  const { delivery, event } = row;
  const schedule = delivery.status === "pending"
    ? { queue: pendingQueue(app), at: delivery.nextAttemptAt }
    : delivery.status === "dead" ? { queue: deadQueue(app, event.orgid), at: delivery.deadAt! } : undefined;
  tx.put(deliveryKey(app, event.orgid, event.id), JSON.stringify(row), schedule);
}

/** Reserved for committed record events. No credentials or request headers in the row. */
export function enqueue(tx: Transaction, app: string, envelope: EventEnvelope, grant: GrantRevision, now: number) {
  const event = EventEnvelope.parse({ ...envelope, idempotencykey: "sdk." + envelope.id });
  const key = deliveryKey(app, event.orgid, event.id);
  if (tx.get(key) !== undefined) throw new Error("Duplicate event id");
  storeDelivery(tx, app, { event, grant, delivery: newDelivery(now) });
}
