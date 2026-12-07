import { WEBHOOK_SIGNATURE_HEADER, matchesFilter, type EventEnvelope } from "@admetos/contracts";
import { publishEvent, type RealtimePublisher } from "@admetos/sdk/realtime";
import { signWebhook } from "@admetos/sdk/webhooks";
import type { QueueMessage } from "./app.js";
import { MAX_DELIVERY_ATTEMPTS, deadLetter, noteDelivered, noteFailedAttempt } from "./failures.js";
import { admit, finish, hold, pump, repause, resume, settleProbe } from "./backpressure.js";
import { inflightLimitFor } from "./limits.js";
import { disableAppSubscriptions, disableUngranted, grantCovers, memoDirectory, type InstallationDirectory } from "./installations.js";
import { openSecret, secretAad } from "./secrets.js";
import { checkResolvedEndpoint, checkWebhookEndpoint, type Resolver } from "@admetos/sdk/ssrf";
import { createLogger, errorFields, inTrace } from "@admetos/sdk/trace";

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
  const d = { ...deps, installations: memoDirectory(deps.installations) };
  const now = deps.now ?? Date.now;
  for (const msg of batch.messages) await inTrace("events", () => consume(msg, d, now));
}

async function consume(msg: Message<QueueMessage>, d: ConsumerDeps, now: () => number): Promise<void> {
  try {
    if (msg.body.kind === "fanout") await fanout(msg.body, d);
    else if (msg.body.kind === "deliver" && msg.body.probe) await probe(msg.body, d, now());
    else if (msg.body.kind === "deliver") {
      const m = msg.body;
      const out = await deliver(m, msg.attempts, d);
      if (out.kind === "retry" && msg.attempts < MAX_DELIVERY_ATTEMPTS) {
        // A retry keeps its slot: the delivery is still in flight.
        await noteFailedAttempt(d.db, m, now());
        msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
        return;
      }
      if (out.kind === "delivered") await noteDelivered(d.db, m, now());
      else if (out.kind === "failed" || out.kind === "retry") await deadLetter(d.db, d.queue, m, { attempts: msg.attempts, status: out.status, error: out.error }, now());
      // Held went back to waiting in its place; anything else ended, so its slot goes to the next waiting delivery.
      if (out.kind !== "held") await endDelivery(d, m, now());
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

/**
 * Free a delivery's slot and send the next waiting one. The delivery itself
 * is settled by now, so a failure to pump is logged, not retried: the cron
 * pumps every minute.
 */
async function endDelivery(d: Pick<ConsumerDeps, "db" | "queue" | "inflightLimits">, m: { orgid: string; eventId: string; subscriptionId: string }, now: number): Promise<void> {
  await finish(d.db, m);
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
async function probe(m: Extract<QueueMessage, { kind: "deliver" }>, d: ConsumerDeps, now: number): Promise<void> {
  const out = await deliver(m, 1, d);
  if (out.kind === "retry") return repause(d.db, m, now);
  if (out.kind === "delivered") await noteDelivered(d.db, m, now);
  else if (out.kind === "failed") await deadLetter(d.db, d.queue, m, { attempts: 1, status: out.status, error: out.error }, now);
  await settleProbe(d.db, m);
  if (out.kind !== "dropped") await resume(d.db, d.queue, m.orgid, m.subscriptionId, now, capFor(d)(m.orgid));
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
      if (m.kind === "deliver") {
        await deadLetter(deps.db, deps.queue, m, { attempts: MAX_DELIVERY_ATTEMPTS, status: null, error: "delivery could not be processed" }, now());
        if (!m.probe) await endDelivery(deps, m, now());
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

async function loadEvent(db: D1Database, orgid: string, id: string): Promise<{ raw: string; event: EventEnvelope } | null> {
  const row = await db.prepare("SELECT envelope FROM events WHERE orgid = ? AND id = ?").bind(orgid, id).first<{ envelope: string }>();
  return row ? { raw: row.envelope, event: JSON.parse(row.envelope) as EventEnvelope } : null;
}

async function fanout(m: Extract<QueueMessage, { kind: "fanout" }>, deps: ConsumerDeps): Promise<void> {
  const loaded = await loadEvent(deps.db, m.orgid, m.id);
  if (!loaded) return;
  const { results } = await deps.db
    .prepare("SELECT id, app, filter, paused_until AS pausedUntil FROM subscriptions WHERE orgid = ? AND disabled_at IS NULL")
    .bind(m.orgid)
    .all<{ id: string; app: string; filter: string; pausedUntil: number | null }>();
  const matching = results.filter((s) => matchesFilter(s.filter, loaded.event.type));
  // Every installation is checked before anything is sent, so a lookup failure retries the whole fan-out cleanly.
  const now = (deps.now ?? Date.now)();
  const targets: typeof matching = [];
  for (const s of matching) {
    const grant = await deps.installations.grant(m.orgid, s.app);
    if (!grant) await disableAppSubscriptions(deps.db, m.orgid, s.app, now);
    else if (!grantCovers(grant, s.filter)) await disableUngranted(deps.db, m.orgid, s.id, now);
    else targets.push(s);
  }
  // Every delivery joins its subscription's queue and is sent while the subscription flows and is under its
  // in-flight cap; a paused one's waits for it, and is not sent to fail (backpressure.ts).
  await admit(deps.db, deps.queue, targets.map((s) => ({ orgid: m.orgid, eventId: m.id, subscriptionId: s.id })), capFor(deps), now);
  // Realtime is a notification, never truth: its failure must not fail the event.
  try {
    await publishEvent(deps.realtime, loaded.event);
  } catch (err) {
    log.error("realtime publish failed", errorFields(err));
  }
}

/** One attempt. Throws (so the message retries) when the key, the event store or Accounts cannot be read. */
async function deliver(m: Extract<QueueMessage, { kind: "deliver" }>, attempt: number, deps: ConsumerDeps): Promise<Outcome> {
  const sub = await deps.db
    .prepare("SELECT app, filter, endpoint, secret, paused_until AS pausedUntil FROM subscriptions WHERE id = ? AND orgid = ? AND disabled_at IS NULL")
    .bind(m.subscriptionId, m.orgid)
    .first<{ app: string; filter: string; endpoint: string; secret: string; pausedUntil: number | null }>();
  if (!sub) return { kind: "dropped" }; // unsubscribed or turned off since fan-out
  // Checked on every attempt, not only at subscribe time: a removed app gets nothing more, queued or not.
  const grant = await deps.installations.grant(m.orgid, sub.app);
  const now = (deps.now ?? Date.now)();
  if (!grant) {
    await disableAppSubscriptions(deps.db, m.orgid, sub.app, now);
    return { kind: "dropped" };
  }
  if (!grantCovers(grant, sub.filter)) {
    await disableUngranted(deps.db, m.orgid, m.subscriptionId, now);
    return { kind: "dropped" };
  }
  const loaded = await loadEvent(deps.db, m.orgid, m.eventId);
  if (!loaded) return { kind: "dropped" };
  // Paused since this delivery was queued (or a redelivery asked for meanwhile): it waits with the backlog.
  if (sub.pausedUntil !== null && !m.probe) {
    await hold(deps.db, m, now);
    return { kind: "held" };
  }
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
    return { kind, status, error };
  };

  const endpoint = checkWebhookEndpoint(sub.endpoint);
  if (!endpoint.ok) return fail("failed", null, endpoint.reason);
  const resolved = await checkResolvedEndpoint(endpoint.url, deps.resolve);
  if (!resolved.ok) return fail(resolved.retry ? "retry" : "failed", null, `refused: ${resolved.reason}`);

  let res: Response;
  try {
    // The webhook carries the publisher's trace on (the envelope's traceparent), as a child span.
    const signature = await signWebhook(secret, loaded.raw);
    res = await inTrace("events", () => deps.fetch(endpoint.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json",
        [WEBHOOK_SIGNATURE_HEADER]: signature,
      },
      body: loaded.raw,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    }), loaded.event.traceparent);
  } catch (err) {
    return fail("retry", null, err instanceof Error ? err.message.slice(0, 500) : "network error");
  }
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
