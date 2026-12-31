import { CALL_APPROVAL_PUBLISHER, isRestrictedEvent, mayReceiveEvent, QuietWatch, WebhookId, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_SUBSCRIPTION_HEADER, matchesFilter, matchesQuiet, type CallApprovalReactor, type EventEnvelope } from "@admetos/contracts";
import { webhookCandidates } from "./webhook-selection.js";
import { publishEvent, type RealtimePublisher } from "@admetos/sdk/realtime";
import { signWebhook } from "@admetos/sdk/webhooks";
import type { QueueMessage } from "./app.js";
import { MAX_DELIVERY_ATTEMPTS, deadLetter, noteDelivered, noteFailedAttempt } from "./failures.js";
import { admit, finish, hold, pump, repause, resume } from "./backpressure.js";
import { deliveryClaim } from "./delivery-claim.js";
import { inflightLimitFor } from "./limits.js";
import {
  deleteSubscription,
  disableAppSubscriptions,
  disableUngranted,
  finalDeliveryAllowed,
  grantCovers,
  memoDirectory,
  removalMatches,
  removalOf,
  type InstallationDirectory,
} from "./installations.js";
import { openSecret, secretAad } from "./secrets.js";
import type { QuietTimers } from "./quiet.js";
import { checkResolvedEndpoint, checkWebhookEndpoint, type Resolver } from "@admetos/sdk/ssrf";
import { sampleRoot } from "@admetos/sdk/spans";
import { createLogger, errorFields, inTrace, setSpanAttributes, setSpanStatus } from "@admetos/sdk/trace";

const log = createLogger("events");

/**
 * Two stages on one queue, so each webhook retries on its own:
 *   fanout  -> one `deliver` message per matching subscription of an app still
 *              installed in the org, then a realtime nudge
 *   deliver -> one signed POST; failures retry with backoff. After
 *              MAX_DELIVERY_ATTEMPTS, or on a failure retrying cannot fix, the
 *              delivery becomes a dead letter the app can list and redeliver
 *              (failures.ts). Every attempt first asks Accounts whether the
 *              app is still installed and still granted the subscription's
 *              filter, so a removed app gets nothing more, queued or not; then
 *              re-checks the endpoint, resolving its hostname, and unseals the
 *              subscription secret; this is the only place that does.
 * A message that throws on its last attempt lands in admetos-events-dlq, whose
 * consumer (handleDeadLetterQueue) records it as a dead letter too.
 *
 * One exception to "a removed app gets nothing": Accounts' own
 * `installation.removed` goes to the app it removed, once (`final`), to each
 * of its subscriptions in that org that the removed installation granted the
 * type, so the app can end access on its side. It is one attempt plus the
 * normal retries, around backpressure; when it ends, delivered or not, the
 * subscription is deleted, so nothing reaches the app afterwards.
 */
export interface ConsumerDeps {
  db: D1Database;
  queue: Queue<QueueMessage>;
  realtime: RealtimePublisher;
  fetch: typeof fetch;
  /** A and AAAA lookup for the SSRF re-check (DNS-over-HTTPS in production). */
  resolve: Resolver;
  /** The webhook secret sealing key. Rejects when not configured: delivery then fails closed and retries. */
  secretKey(): Promise<CryptoKey>;
  /** Accounts' answer on installations. Rejects when unreachable: delivery then fails closed and retries. */
  installations: InstallationDirectory;
  now?: () => number;
  /** Deliveries in flight per subscription, per org id (ADR 0024 amendment, `INFLIGHT_LIMITS`); default `DEFAULT_INFLIGHT_LIMIT`. */
  inflightLimits?: Record<string, number>;
  /** Quiet watch timers (ADR 0039): fan-out arms the timer of each subscription a matching event reaches. */
  quietTimers?: QuietTimers;
  /** Accounts' approval notices (`APPROVAL_NOTICES` binding): Govern's held calls become inbox items for whoever may decide. Absent: none. */
  approvals?: CallApprovalReactor;
}

export const WEBHOOK_TIMEOUT_MS = 10_000;

export function backoffSeconds(attempts: number): number {
  return Math.min(30 * 2 ** Math.max(0, attempts - 1), 3600);
}

type Outcome =
  | { kind: "delivered" }
  | { kind: "held" } // the subscription is paused: the delivery waits in held_deliveries (backpressure.ts)
  | { kind: "dropped" } // nothing is owed any more: unsubscribed, turned off, uninstalled, not granted, or no such event
  | { kind: "retry"; status: number | null; error: string | null }
  | { kind: "failed"; status: number | null; error: string | null }; // retrying will not help

export async function handleQueue(batch: { readonly messages: readonly Message<QueueMessage>[] }, deps: ConsumerDeps): Promise<void> {
  const d = { ...deps, live: deps.installations, installations: memoDirectory(deps.installations) };
  const now = deps.now ?? Date.now;
  for (const msg of batch.messages) await inTrace("events", () => consume(msg, d, now));
}

// Legacy subscriptions keep the batch lookup contract. For a stamped
// registration share only within one fan-out and ask afresh on each send.
type BatchDeps = ConsumerDeps & { live: InstallationDirectory };

async function consume(msg: Message<QueueMessage>, d: BatchDeps, now: () => number): Promise<void> {
  try {
    if (msg.body.kind === "fanout") await fanout(msg.body, d);
    else if (msg.body.kind === "approval") await approval(msg.body, d);
    else if (msg.body.kind === "deliver" && msg.body.probe) await probe(msg.body, d, now());
    else if (msg.body.kind === "deliver" && msg.body.final) {
      const m = msg.body;
      const out = await deliverFinal(m, msg.attempts, d);
      if (out.kind === "retry" && msg.attempts < MAX_DELIVERY_ATTEMPTS) {
        msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
        return;
      }
      // Delivered, refused, or out of attempts: the removed app's last delivery is over, and so is the subscription.
      if (out.kind !== "dropped") await deleteSubscription(d.db, m.orgid, m.subscriptionId);
    } else if (msg.body.kind === "deliver") {
      const m = msg.body;
      const out = await deliver(m, msg.attempts, d);
      if (out.kind === "retry" && msg.attempts < MAX_DELIVERY_ATTEMPTS) {
        // A retry keeps its slot: the delivery is still in flight.
        if (await noteFailedAttempt(d.db, m, now())) msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
        else msg.ack();
        return;
      }
      if (await settle(d, m, out, msg.attempts, now())) await sendNext(d, m, now());
    }
    msg.ack();
  } catch (err) {
    log.error("queue message failed", errorFields(err));
    msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
  }
}

function capFor(d: Pick<ConsumerDeps, "inflightLimits">) {
  return (orgid: string) => inflightLimitFor(d.inflightLimits ?? {}, orgid);
}

type Delivery = Extract<QueueMessage, { kind: "deliver" }>;

/** A held delivery already went back to waiting. A stale completion changes nothing. */
async function settle(d: ConsumerDeps, m: Delivery, out: Outcome, attempts: number, now: number) {
  if (out.kind === "held") return false;
  if (out.kind === "dropped") return finish(d.db, m);
  if (out.kind === "delivered") return noteDelivered(d.db, m, now);
  return deadLetter(d.db, d.queue, m, { attempts, status: out.status, error: out.error }, now);
}

/** The claim is settled. If the next send fails cron will try again. */
async function sendNext(d: Pick<ConsumerDeps, "db" | "queue" | "inflightLimits">, m: Delivery, now: number): Promise<void> {
  try {
    await pump(d.db, d.queue, m.orgid, m.subscriptionId, capFor(d)(m.orgid), now);
  } catch (err) {
    log.error("next delivery not sent; the cron will", { subscription: m.subscriptionId, ...errorFields(err) });
  }
}

/**
 * A probe of a paused subscription (backpressure.ts): one attempt with its
 * oldest held delivery. Through: the held row is settled and the
 * subscription resumes. A failure retrying might fix: paused again, for
 * longer, the held row kept. A refusal retrying cannot fix: the endpoint is
 * answering, so the delivery is dead-lettered and the subscription resumes.
 */
async function probe(m: Extract<QueueMessage, { kind: "deliver" }>, d: BatchDeps, now: number): Promise<void> {
  const out = await deliver(m, 1, d);
  if (out.kind === "retry") return repause(d.db, m, now);
  if (await settle(d, m, out, 1, now) && out.kind !== "dropped") {
    await resume(d.db, d.queue, m.orgid, m.subscriptionId, now, capFor(d)(m.orgid), m);
  }
}

/**
 * Consumer of admetos-events-dlq: messages whose processing threw on every
 * attempt. A delivery is recorded as a dead letter so the app sees it; a
 * fan-out that never ran is logged, and its event stays in the log for
 * cursor reads.
 */
export async function handleDeadLetterQueue(
  batch: { readonly messages: readonly Message<QueueMessage>[] },
  deps: Pick<ConsumerDeps, "db" | "queue" | "now" | "inflightLimits">,
): Promise<void> {
  const now = deps.now ?? Date.now;
  for (const msg of batch.messages) {
    try {
      const m = msg.body;
      if (m.kind === "deliver" && m.final) {
        // Nothing is owed to a removed app after its final delivery, sent or not.
        await deleteSubscription(deps.db, m.orgid, m.subscriptionId);
      } else if (m.kind === "deliver") {
        const settled = await deadLetter(deps.db, deps.queue, m, {
          attempts: MAX_DELIVERY_ATTEMPTS, status: null, error: "delivery could not be processed",
        }, now());
        if (settled && !m.probe) await sendNext(deps, m, now());
      } else if (m.kind === "approval") {
        log.error("approval notices dead-lettered; nobody was told in the app", { orgid: m.orgid, eventId: m.id });
      } else {
        log.error("fan-out dead-lettered; no webhook was sent", { orgid: m.orgid, eventId: m.id });
      }
      msg.ack();
    } catch (err) {
      log.error("dead letter not recorded", errorFields(err));
      msg.retry({ delaySeconds: 60 });
    }
  }
}

async function loadEvent(db: D1Database, orgid: string, id: string): Promise<{ raw: string; event: EventEnvelope; publisherApp: string; receivedAt: number } | null> {
  const row = await db
    .prepare("SELECT envelope, publisher_app AS publisherApp, received_at AS receivedAt FROM events WHERE orgid = ? AND id = ?")
    .bind(orgid, id)
    .first<{ envelope: string; publisherApp: string; receivedAt: number }>();
  return row ? { raw: row.envelope, event: JSON.parse(row.envelope) as EventEnvelope, publisherApp: row.publisherApp, receivedAt: row.receivedAt } : null;
}

async function fanout(m: Extract<QueueMessage, { kind: "fanout" }>, deps: BatchDeps): Promise<void> {
  const loaded = await loadEvent(deps.db, m.orgid, m.id);
  if (!loaded) return;
  // An app's removal also reads the removed app's subscriptions a delivery has turned off since (finalDeliveryAllowed).
  const removal = removalOf(loaded.event, loaded.publisherApp, m.orgid);
  const results = await webhookCandidates(deps.db, m.orgid, loaded.event.type, removal?.appId);
  // A type only some apps may receive (a remembered folder's, Stored's alone) reaches no other app, whatever it subscribed to.
  const matching = results.filter((s) => matchesFilter(s.filter, loaded.event.type) && mayReceiveEvent(s.app, loaded.event.type));
  // Every installation is checked before anything is sent, so a lookup failure retries the whole fan-out cleanly.
  const now = (deps.now ?? Date.now)();
  const targets: typeof matching = [];
  const finals: typeof matching = [];
  const current = memoDirectory(deps.live);
  for (const s of matching) {
    if (removal?.appId === s.app && !removalMatches(removal, s.instance)) continue;
    const directory = s.instance === null ? deps.installations : current;
    const grant = await directory.grant(m.orgid, s.app);
    if (removal && s.app === removal.appId && !grant) {
      if (await finalDeliveryAllowed(directory, m.orgid, removal, s)) finals.push(s);
      else if (s.disabledAt === null) await disableAppSubscriptions(deps.db, m.orgid, s.app, now, s.instance);
    } else if (s.disabledAt !== null) continue; // read only for a removed app's final delivery
    else if (!grant) await disableAppSubscriptions(deps.db, m.orgid, s.app, now, s.instance);
    else if (!grantCovers(grant, s.filter, s.instance)) await disableUngranted(deps.db, m.orgid, s.id, now);
    else targets.push(s);
  }
  // A matching event ends the quiet window of each subscription it reaches (ADR 0039). Armed with the time the bus stored
  // the event, so a fan-out that runs again arms nothing new; before anything is sent, so a timer that cannot be reached
  // retries the fan-out cleanly rather than leave a watch to announce a silence that did not happen.
  for (const s of targets) {
    if (!s.quiet) continue;
    const watch = QuietWatch.safeParse(JSON.parse(s.quiet));
    if (!watch.success || !matchesQuiet(watch.data.match, loaded.event)) continue;
    if (!deps.quietTimers) {
      log.error("quiet watch with no timers configured", { subscription: s.id });
      continue;
    }
    await deps.quietTimers.arm({ orgid: m.orgid, subscriptionId: s.id, afterSeconds: watch.data.after_seconds, at: loaded.receivedAt });
  }
  // Every delivery joins its subscription's queue and is sent while the subscription flows and is under its
  // in-flight cap; a paused one's waits for it, and is not sent to fail (backpressure.ts).
  await admit(deps.db, deps.queue, targets.map((s) => ({ orgid: m.orgid, eventId: m.id, subscriptionId: s.id })), capFor(deps), now);
  // A removed app's final delivery goes around both: it is the one thing the app is still owed there.
  if (finals.length) {
    await deps.queue.sendBatch(finals.map((s) => ({ body: { kind: "deliver", orgid: m.orgid, eventId: m.id, subscriptionId: s.id, final: true } satisfies QueueMessage })));
  }
  // Govern's approval events also go to Accounts, which notifies whoever may decide; as their own message, so a
  // failure there retries that alone and never a webhook.
  if (deps.approvals && isCallApproval(loaded.event, loaded.publisherApp)) await deps.queue.send({ kind: "approval", orgid: m.orgid, id: m.id } satisfies QueueMessage);
  // Realtime is a notification, never truth: its failure must not fail the event. An event only named apps may
  // receive is never announced on the org's channel, which any of its apps can read.
  try {
    if (!isRestrictedEvent(loaded.event.type)) await publishEvent(deps.realtime, loaded.event);
  } catch (err) {
    log.error("realtime publish failed", errorFields(err));
  }
}

/** An approval event only Govern may publish: anyone else's is ignored, whatever its type says. */
export function isCallApproval(e: Pick<EventEnvelope, "type">, publisherApp: string): boolean {
  return publisherApp === CALL_APPROVAL_PUBLISHER && e.type.startsWith("com.admetos.govern.call_approval.");
}

/** Hand one of Govern's approval events to Accounts. Throws (so the message retries) when Accounts does. */
async function approval(m: Extract<QueueMessage, { kind: "approval" }>, deps: ConsumerDeps): Promise<void> {
  if (!deps.approvals) return;
  const loaded = await loadEvent(deps.db, m.orgid, m.id);
  if (!loaded || !isCallApproval(loaded.event, loaded.publisherApp)) return;
  const e = loaded.event;
  await deps.approvals.apply(m.orgid, { id: e.id, type: e.type, ...(e.subject ? { subject: e.subject } : {}), ...(e.data === undefined ? {} : { data: e.data }) });
}

/** One attempt. Throws (so the message retries) when the key, the event store or Accounts cannot be read. */
async function deliver(m: Extract<QueueMessage, { kind: "deliver" }>, attemptNo: number, deps: BatchDeps): Promise<Outcome> {
  // A delayed duplicate can outlive a newer claim of the same row.
  const claim = deliveryClaim(m);
  const sub = await deps.db.prepare(
    `SELECT app, filter, endpoint, secret, webhook_installation AS instance, paused_until AS pausedUntil FROM subscriptions
     WHERE id = ? AND orgid = ? AND disabled_at IS NULL AND ${claim.exists}`,
  ).bind(m.subscriptionId, m.orgid, ...claim.args)
    .first<{ app: string; filter: string; endpoint: string; secret: string; instance: string | null; pausedUntil: number | null }>();
  if (!sub) return { kind: "dropped" }; // unsubscribed or turned off since fan-out
  // Checked on every attempt, not only at subscribe time: a removed app gets nothing more, queued or not.
  const directory = sub.instance === null ? deps.installations : deps.live;
  const grant = await directory.grant(m.orgid, sub.app);
  const now = (deps.now ?? Date.now)();
  if (!grant) {
    await disableAppSubscriptions(deps.db, m.orgid, sub.app, now, sub.instance);
    return { kind: "dropped" };
  }
  if (!grantCovers(grant, sub.filter, sub.instance)) {
    await disableUngranted(deps.db, m.orgid, m.subscriptionId, now);
    return { kind: "dropped" };
  }
  const loaded = await loadEvent(deps.db, m.orgid, m.eventId);
  if (!loaded || !mayReceiveEvent(sub.app, loaded.event.type)) return { kind: "dropped" };
  const removal = removalOf(loaded.event, loaded.publisherApp, m.orgid);
  if (removal?.appId === sub.app && !removalMatches(removal, sub.instance)) return { kind: "dropped" };
  // Paused since this delivery was queued (or a redelivery asked for meanwhile): it waits with the backlog.
  if (sub.pausedUntil !== null && !m.probe) {
    await hold(deps.db, m);
    return { kind: "held" };
  }
  // Every attempt is one span in the event's trace, a child of the publisher's span (ADR 0029): the
  // attempts of one delivery, retries and redeliveries included, read as one trace. An envelope
  // without a traceparent gets one derived from its id, so its attempts still share a trace.
  const traceparent = loaded.event.traceparent ?? (await derivedTraceparent(m.orgid, m.eventId));
  return inTrace("events", () => sendAttempt(m, attemptNo, sub, loaded, deps), traceparent, {
    name: "events.deliver",
    kind: "consumer",
    attributes: {
      "admetos.org": m.orgid,
      "admetos.app": sub.app,
      "admetos.event.type": loaded.event.type,
      "admetos.event.id": m.eventId,
      "admetos.delivery.attempt": attemptNo,
    },
  });
}

/**
 * The final delivery of `installation.removed` to the app it removed. Each
 * attempt checks again that the event removed this app, that the app is still
 * not installed (installed again, it gets nothing from this path) and that the
 * removed installation granted the subscription's filter. One attempt.
 */
async function deliverFinal(m: Extract<QueueMessage, { kind: "deliver" }>, attemptNo: number, deps: BatchDeps): Promise<Outcome> {
  const sub = await deps.db
    .prepare("SELECT app, filter, endpoint, secret, webhook_installation AS instance, disabled_at AS disabledAt, disabled_reason AS disabledReason FROM subscriptions WHERE id = ? AND orgid = ?")
    .bind(m.subscriptionId, m.orgid)
    .first<{ app: string; filter: string; endpoint: string; secret: string; instance: string | null; disabledAt: number | null; disabledReason: string | null }>();
  if (!sub) return { kind: "dropped" }; // its final delivery already ended
  const loaded = await loadEvent(deps.db, m.orgid, m.eventId);
  const removal = loaded ? removalOf(loaded.event, loaded.publisherApp, m.orgid) : null;
  if (!loaded || !removal || removal.appId !== sub.app) return { kind: "dropped" };
  const directory = sub.instance === null ? deps.installations : deps.live;
  if (await directory.grant(m.orgid, sub.app)) return { kind: "dropped" };
  if (!(await finalDeliveryAllowed(directory, m.orgid, removal, sub))) {
    if (sub.disabledAt === null) await disableAppSubscriptions(deps.db, m.orgid, sub.app, (deps.now ?? Date.now)(), sub.instance);
    return { kind: "dropped" };
  }
  const traceparent = loaded.event.traceparent ?? (await derivedTraceparent(m.orgid, m.eventId));
  return inTrace("events", () => sendAttempt(m, attemptNo, sub, loaded, deps), traceparent, {
    name: "events.deliver",
    kind: "consumer",
    attributes: {
      "admetos.org": m.orgid,
      "admetos.app": sub.app,
      "admetos.event.type": loaded.event.type,
      "admetos.event.id": m.eventId,
      "admetos.delivery.attempt": attemptNo,
    },
  });
}

/**
 * A trace id for an event whose envelope carries none: the first 128 bits of
 * SHA-256 over `<org>/<id>`, the parent span the next 64, so every attempt
 * at it lands in the same trace.
 */
export async function derivedTraceparent(orgid: string, eventId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgid}/${eventId}`)));
  let hex = "";
  for (const b of digest) hex += b.toString(16).padStart(2, "0");
  // All-zero ids are invalid; SHA-256 makes them as good as impossible, but never send one.
  const traceId = /[^0]/.test(hex.slice(0, 32)) ? hex.slice(0, 32) : `${hex.slice(0, 31)}1`;
  const spanId = /[^0]/.test(hex.slice(32, 48)) ? hex.slice(32, 48) : `${hex.slice(32, 47)}1`;
  return `00-${traceId}-${spanId}-${sampleRoot(traceId) ? "01" : "00"}`;
}

/** The signed POST itself and its record, inside the attempt's span. */
async function sendAttempt(
  m: Extract<QueueMessage, { kind: "deliver" }>,
  attempt: number,
  sub: { app: string; endpoint: string; secret: string },
  loaded: { raw: string; event: EventEnvelope },
  deps: ConsumerDeps,
): Promise<Outcome> {
  // Throws (so the message retries) when the key is missing or the ciphertext does not open.
  const secret = await openSecret(await deps.secretKey(), sub.secret, secretAad(m.subscriptionId, m.orgid));

  const record = async (status: number | null, ok: boolean, error: string | null) => {
    await deps.db
      .prepare(
        "INSERT INTO deliveries (orgid, event_id, subscription_id, attempt, status, ok, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(m.orgid, m.eventId, m.subscriptionId, attempt, status, ok ? 1 : 0, error, (deps.now ?? Date.now)())
      .run();
  };
  const fail = async (kind: "retry" | "failed", status: number | null, error: string): Promise<Outcome> => {
    await record(status, false, error);
    setSpanStatus("error");
    return { kind, status, error };
  };

  const endpoint = checkWebhookEndpoint(sub.endpoint);
  if (!endpoint.ok) return fail("failed", null, endpoint.reason);
  const resolved = await checkResolvedEndpoint(endpoint.url, deps.resolve);
  if (!resolved.ok) return fail(resolved.retry ? "retry" : "failed", null, `refused: ${resolved.reason}`);

  let res: Response;
  try {
    // The webhook carries the trace on, as a child span of this attempt.
    const signature = await signWebhook(secret, loaded.raw);
    res = await deps.fetch(endpoint.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json",
        [WEBHOOK_SIGNATURE_HEADER]: signature,
        ...(WebhookId.safeParse(m.subscriptionId).success && { [WEBHOOK_SUBSCRIPTION_HEADER]: m.subscriptionId }),
      },
      body: loaded.raw,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
  } catch (err) {
    return fail("retry", null, err instanceof Error ? err.message.slice(0, 500) : "network error");
  }
  setSpanAttributes({ "http.response.status_code": res.status });
  // Redirects are never followed: the target was not checked, and could be private.
  if (res.status >= 300 && res.status < 400) {
    return fail("failed", res.status, `refused: HTTP ${res.status} redirect; redirects are not followed`); // the receiver must register the final URL
  }
  if (res.status >= 200 && res.status < 300) {
    await record(res.status, true, null);
    return { kind: "delivered" };
  }
  // 4xx other than timeout/rate-limit is the receiver refusing: retrying will not help.
  const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
  return fail(permanent ? "failed" : "retry", res.status, `HTTP ${res.status}`);
}
