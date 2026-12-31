import * as z from "zod";
import { mayReceiveEvent } from "./drive.js";
import {
  EventEnvelope, MAX_INLINE_DATA_BYTES, TypeFilter, appFromSource, appFromType, dataBytes, matchesFilter,
} from "./events.js";
import { AppId } from "./ids.js";

/** Limits shared by the bus, hosts and independent worker clients. */
export const CONSUMER_LIMITS = Object.freeze({
  positions: 20, batch: 100, outstanding: 1000, attempts: 20,
  leaseMinSeconds: 5, leaseMaxSeconds: 3600, delayMaxSeconds: 3600,
  defaultAttempts: 5, defaultLeaseSeconds: 60, defaultBatch: 10,
});

export const ConsumerName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/);
export const LeaseHandle = z.string().regex(/^[1-9][0-9]{0,14}\.[0-9a-f]{16}$/);

const count = z.number().int().nonnegative();
const policy = {
  consumerVersion: z.literal(1),
  orgId: z.string().min(1).max(128),
  appId: AppId,
  filter: TypeFilter.max(200),
  maxAttempts: z.number().int().min(1).max(CONSUMER_LIMITS.attempts),
  leaseSeconds: z.number().int().min(CONSUMER_LIMITS.leaseMinSeconds).max(CONSUMER_LIMITS.leaseMaxSeconds),
};

/** Creation binds the intended caller as well as the initial position.
 * Repeating it for an existing consumer never rewinds the log. */
export const ConsumerRequest = z.strictObject({ ...policy, start: z.enum(["now", "beginning"]) });
export type ConsumerRequest = z.infer<typeof ConsumerRequest>;

/** Immutable identity returned for one lifetime. A name may be reused.
 * Keep the complete binding in trusted storage until explicit replacement. */
export const ConsumerBinding = z.strictObject({
  ...policy, name: ConsumerName, id: z.string().regex(/^con_[0-9a-f]{32}$/), createdAt: count,
});
export type ConsumerBinding = z.infer<typeof ConsumerBinding>;

export const ConsumerLag = z.strictObject({
  pending: count, capped: z.boolean(), inFlight: count, delayed: count,
  oldestPendingAgeMs: count.nullable(), deadLettered: count,
}).refine(l => l.inFlight + l.delayed <= CONSUMER_LIMITS.outstanding, "Too many outstanding deliveries");
export type ConsumerLag = z.infer<typeof ConsumerLag>;

const lease = z.strictObject({
  id: LeaseHandle, attempt: z.number().int().min(1).max(CONSUMER_LIMITS.attempts), event: EventEnvelope,
});

/** Transport-independent checks on a single ordered response. The host
 * must also compare the binding, request size and current authorization. */
export const ConsumerBatch = z.strictObject({
  binding: ConsumerBinding, lag: ConsumerLag, full: z.boolean(), contended: z.boolean(),
  events: z.array(lease).max(CONSUMER_LIMITS.batch),
}).refine(({ events, full, contended, binding }) => {
  if (full && contended || (full || contended) && events.length) return false;
  let last = 0;
  const ids = new Set<string>();
  const subjects = new Set<string>();
  for (const { id, attempt, event } of events) {
    const seq = Number(id.split(".")[0]);
    if (!Number.isSafeInteger(seq) || seq <= last || ids.has(event.id) || attempt > binding.maxAttempts) return false;
    if (event.subject !== undefined) {
      if (subjects.has(event.subject)) return false;
      subjects.add(event.subject);
    }
    try {
      if (event.orgid !== binding.orgId || !matchesFilter(binding.filter, event.type) ||
          appFromType(event.type) !== appFromSource(event.source) || !mayReceiveEvent(binding.appId, event.type) ||
          dataBytes(event.data) > MAX_INLINE_DATA_BYTES) return false;
    } catch { return false; }
    last = seq;
    ids.add(event.id);
  }
  return true;
}, "Invalid lease order, event scope or delivery");
export type ConsumerBatch = z.infer<typeof ConsumerBatch>;
