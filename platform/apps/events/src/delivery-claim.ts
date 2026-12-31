/**
 * A claim stays private to the service. An outstanding ordinary delivery
 * owns its active row. A probe owns a particular rearming of the pause
 * while its event is waiting. A pre-migration claim matches SQL NULL only.
 *
 * Use the same test on the read before HTTP and on each state transition.
 * A second consumer can have already started the same request. Exactly one
 * terminal transaction may change the work list and subscription health.
 */
export type DeliveryTarget = {
  orgid: string;
  subscriptionId: string;
  eventId: string;
  claim?: string;
  probe?: boolean;
};

export function deliveryClaim(t: DeliveryTarget) {
  const state = t.probe
    ? `inflight_at IS NULL AND EXISTS (
         SELECT 1 FROM subscriptions p
         WHERE p.orgid = held_deliveries.orgid AND p.id = held_deliveries.subscription_id
           AND p.disabled_at IS NULL AND p.paused_until IS NOT NULL AND p.probe_claim IS ?
       )`
    : "inflight_at IS NOT NULL AND delivery_claim IS ?";
  const condition = `orgid = ? AND subscription_id = ? AND event_id = ? AND ${state}`;
  const args = [t.orgid, t.subscriptionId, t.eventId, t.claim ?? null];
  return {
    exists: `EXISTS (SELECT 1 FROM held_deliveries WHERE ${condition})`,
    args,
    remove(db: D1Database) {
      return db.prepare(`DELETE FROM held_deliveries WHERE ${condition}`).bind(...args);
    },
  };
}
