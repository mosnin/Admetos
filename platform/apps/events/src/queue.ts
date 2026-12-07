import { WEBHOOK_SIGNATURE_HEADER, matchesFilter, type EventEnvelope } from "@admetos/contracts";
import { publishEvent, type RealtimePublisher } from "@admetos/sdk/realtime";
import { signWebhook } from "@admetos/sdk/webhooks";
import type { QueueMessage } from "./app.js";
import { openSecret, secretAad } from "./secrets.js";
import { checkResolvedEndpoint, checkWebhookEndpoint, type Resolver } from "@admetos/sdk/ssrf";

/**
 * Two stages on one queue, so each webhook retries on its own:
 *   fanout  -> one `deliver` message per matching subscription, then a realtime nudge
 *   deliver -> one signed POST; failures retry with backoff, and after the
 *              queue's max_retries (4, so 5 attempts) land in admetos-events-dlq.
 *              Every attempt re-checks the endpoint, resolving its hostname, and
 *              unseals the subscription secret; this is the only place that does.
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
  now?: () => number;
}

export const WEBHOOK_TIMEOUT_MS = 10_000;

export function backoffSeconds(attempts: number): number {
  return Math.min(30 * 2 ** Math.max(0, attempts - 1), 3600);
}

export async function handleQueue(batch: { readonly messages: readonly Message<QueueMessage>[] }, deps: ConsumerDeps): Promise<void> {
  for (const msg of batch.messages) {
    try {
      if (msg.body.kind === "fanout") await fanout(msg.body, deps);
      else if (msg.body.kind === "deliver") {
        if (!(await deliver(msg.body, msg.attempts, deps))) {
          msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
          continue;
        }
      }
      msg.ack();
    } catch (err) {
      console.error("events: queue message failed", err);
      msg.retry({ delaySeconds: backoffSeconds(msg.attempts) });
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
    .prepare("SELECT id, filter FROM subscriptions WHERE orgid = ? AND disabled_at IS NULL")
    .bind(m.orgid)
    .all<{ id: string; filter: string }>();
  const targets = results.filter((s) => matchesFilter(s.filter, loaded.event.type));
  for (let i = 0; i < targets.length; i += 100) {
    await deps.queue.sendBatch(
      targets.slice(i, i + 100).map((s) => ({
        body: { kind: "deliver", orgid: m.orgid, eventId: m.id, subscriptionId: s.id } satisfies QueueMessage,
      })),
    );
  }
  // Realtime is a notification, never truth: its failure must not fail the event.
  try {
    await publishEvent(deps.realtime, loaded.event);
  } catch (err) {
    console.error("events: realtime publish failed", err);
  }
}

/** Returns false when the attempt should be retried. */
async function deliver(m: Extract<QueueMessage, { kind: "deliver" }>, attempt: number, deps: ConsumerDeps): Promise<boolean> {
  const sub = await deps.db
    .prepare("SELECT endpoint, secret FROM subscriptions WHERE id = ? AND orgid = ? AND disabled_at IS NULL")
    .bind(m.subscriptionId, m.orgid)
    .first<{ endpoint: string; secret: string }>();
  if (!sub) return true; // unsubscribed since fan-out
  const loaded = await loadEvent(deps.db, m.orgid, m.eventId);
  if (!loaded) return true;
  // Throws (so the message retries) when the key is missing or the ciphertext does not open.
  const secret = await openSecret(await deps.secretKey(), sub.secret, secretAad(m.subscriptionId, m.orgid));

  const record = (status: number | null, ok: boolean, error: string | null) =>
    deps.db
      .prepare(
        "INSERT INTO deliveries (orgid, event_id, subscription_id, attempt, status, ok, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(m.orgid, m.eventId, m.subscriptionId, attempt, status, ok ? 1 : 0, error, (deps.now ?? Date.now)())
      .run();

  const endpoint = checkWebhookEndpoint(sub.endpoint);
  if (!endpoint.ok) {
    await record(null, false, endpoint.reason);
    return true; // permanent
  }
  const resolved = await checkResolvedEndpoint(endpoint.url, deps.resolve);
  if (!resolved.ok) {
    await record(null, false, `refused: ${resolved.reason}`);
    return !resolved.retry;
  }

  let res: Response;
  try {
    res = await deps.fetch(endpoint.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json",
        [WEBHOOK_SIGNATURE_HEADER]: await signWebhook(secret, loaded.raw),
      },
      body: loaded.raw,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
  } catch (err) {
    await record(null, false, err instanceof Error ? err.message.slice(0, 500) : "network error");
    return false;
  }
  const ok = res.status >= 200 && res.status < 300;
  // Redirects are never followed: the target was not checked, and could be private.
  if (res.status >= 300 && res.status < 400) {
    await record(res.status, false, `refused: HTTP ${res.status} redirect; redirects are not followed`);
    return true; // permanent: the receiver must register the final URL
  }
  await record(res.status, ok, ok ? null : `HTTP ${res.status}`);
  if (ok) return true;
  // 4xx other than timeout/rate-limit is the receiver refusing: retrying will not help.
  const permanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
  return permanent;
}
