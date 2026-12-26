import {
  ADMETOS_ISSUER, DEFAULT_DELIVERY_POLICY, DeadLetter, EVENTS_AUDIENCE, EventEnvelope, GrantRevision,
  claimDelivery, hasScope, publishVerdict, redriveDelivery, settleDelivery, type DeliveryPolicy, type PublishVerdict,
} from "@admetos/contracts";
import type { Application } from "./definition.js";
import { basicAuth, machineForm } from "./oauth.js";
import { deadQueue, deliveryKey, pendingQueue, storeDelivery, type QueueEntry } from "./queue.js";
import { sameGrant } from "./records.js";
import type { AtomicStore, StoreReader, Transaction, DueKey } from "./storage.js";
import { AdmetosError, boundedInteger, isObject, postOnce, serviceBase, type RequestMetric } from "./transport.js";

export interface DeliveryTarget {
  readonly appId: string;
  readonly orgId: string;
  readonly subject: string;
  readonly grant: GrantRevision;
}

export interface OutboxOptions {
  app: Application;
  store: AtomicStore;
  clientId: string;
  clientSecret: string;
  /** Check the current installation and publication grant, independently of the original tool handler. */
  current(tx: StoreReader, target: DeliveryTarget): GrantRevision | null;
  issuer?: string;
  eventsUrl?: string;
  policy?: Partial<DeliveryPolicy>;
  fetch?: typeof fetch;
  now?: () => number;
  /** Defaults to a JSON log with operation, attempt, duration, trace id, status and failure class. */
  onRequest?: (metric: RequestMetric) => void;
}

export interface DrainReport {
  claimed: number;
  sent: number;
  pending: number;
  dead: number;
  superseded: number;
}

export interface LetterPage {
  letters: DeadLetter[];
  next?: DueKey;
}

export interface Outbox {
  /** Run from a durable alarm, cron or equivalent. Claims one due row at a time. */
  drain(opts?: { limit?: number; signal?: AbortSignal }): Promise<DrainReport>;
  nextAttemptAt(): number | undefined;
  /** These operator functions require the host to authorize the operator for this workspace. */
  deadLetters(orgId: string, opts?: { limit?: number; after?: DueKey }): LetterPage;
  redrive(orgId: string, eventId: string): boolean;
}

interface Attempt {
  verdict: PublishVerdict;
  reason?: string;
  retryAfterMs?: number;
}

function policyFor(override?: Partial<DeliveryPolicy>) {
  const policy = { ...DEFAULT_DELIVERY_POLICY, ...override };
  for (const n of Object.values(policy)) boundedInteger(n, 86_400_000);
  if (policy.maxAttempts > 100 || policy.callTimeoutMs > 120_000 || policy.baseDelayMs > policy.maxDelayMs ||
      policy.leaseMs <= 2 * policy.callTimeoutMs) throw new TypeError("Invalid delivery policy");
  return policy;
}

export function outbox(options: OutboxOptions): Outbox {
  const { app, store, current, now = Date.now } = options;
  const appId = app.manifest.id;
  const queue = pendingQueue(appId);
  const issuer = serviceBase(options.issuer ?? ADMETOS_ISSUER);
  const bus = serviceBase(options.eventsUrl ?? "https://events.admetos.org");
  const policy = policyFor(options.policy);
  if (!options.clientId || !options.clientSecret || typeof current !== "function") throw new TypeError("Expected installation credentials and access check");
  const auth = basicAuth(options.clientId, options.clientSecret);
  const http = {
    fetch: options.fetch, timeoutMs: policy.callTimeoutMs,
    onRequest: options.onRequest ?? ((m: RequestMetric) => console.info(JSON.stringify(m))),
  };

  function load(tx: StoreReader, key: string): QueueEntry {
    const row = JSON.parse(tx.get(key)!) as QueueEntry;
    const event = EventEnvelope.parse(row.event);
    const grant = GrantRevision.parse(row.grant);
    if (key !== deliveryKey(appId, event.orgid, event.id) || event.actorid !== appId ||
        event.actortype !== "system" || !event.subject || event.source !== "adm://" + appId ||
        event.idempotencykey !== "sdk." + event.id) throw new Error("Unexpected outbox identity");
    return { event, grant, delivery: row.delivery };
  }

  function allowed(tx: StoreReader, row: QueueEntry): boolean {
    const { orgid: orgId, subject, type } = row.event;
    if (!app.manifest.events.publishes.some((p) => p.type === type)) return false;
    const stamp = current(tx, Object.freeze({ appId, orgId, subject: subject!, grant: Object.freeze(row.grant) }));
    return sameGrant(row.grant, GrantRevision.safeParse(stamp).data ?? null);
  }

  function claim(tx: Transaction) {
    const time = now();
    const first = tx.due(queue, time, 1)[0];
    if (!first) return;
    const row = load(tx, first.key);
    const claimId = crypto.randomUUID();
    const delivery = claimDelivery(row.delivery, time, claimId, policy);
    if (!delivery) throw new Error("Inconsistent outbox index");
    storeDelivery(tx, appId, { ...row, delivery });
    return { key: first.key, claimId };
  }

  async function publish(key: string, claimId: string, signal?: AbortSignal): Promise<Attempt> {
    // Recheck the lease and installation on both sides of token acquisition.
    const check = () => store.transaction((tx) => {
      const row = load(tx, key);
      if (row.delivery.claimId !== claimId || row.delivery.nextAttemptAt <= now() || !allowed(tx, row)) return;
      return row.event;
    });
    const event = check();
    if (!event) return { verdict: "dead", reason: "grant_changed" };
    const { traceparent } = event;
    const token = await postOnce(http, {
      operation: "token", url: issuer + "/oauth2/token", authorization: auth, signal, traceparent,
      body: machineForm({ org: event.orgid, resource: EVENTS_AUDIENCE, scopes: ["events:publish"] }).toString(),
    });
    if (token.status !== 200) {
      const verdict = publishVerdict(token.status);
      return { verdict: verdict === "published" ? "retry" : verdict, reason: "token_http_" + token.status, retryAfterMs: token.retryAfterMs };
    }
    const data = token.data;
    if (!isObject(data) || typeof data.access_token !== "string" || !/^[\x21-\x7e]{1,16384}$/.test(data.access_token) ||
        typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer" ||
        typeof data.scope !== "string" || !hasScope(data.scope, "events:publish")) {
      return { verdict: "retry", reason: "invalid_token_response" };
    }
    if (!check()) return { verdict: "dead", reason: "grant_changed" };
    const response = await postOnce(http, {
      operation: "publish", url: bus + "/v1/events", authorization: "Bearer " + data.access_token, signal, traceparent,
      body: JSON.stringify({ events: [event] }),
    });
    const verdict = publishVerdict(response.status, response.data);
    if (verdict === "published") {
      const ids = isObject(response.data) && response.data.accepted;
      if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== event.id) return { verdict: "retry", reason: "missing_acknowledgement" };
      return { verdict };
    }
    return { verdict, reason: "events_http_" + response.status, retryAfterMs: response.retryAfterMs };
  }

  return {
    nextAttemptAt: () => store.transaction((tx) => tx.due(queue, Number.MAX_SAFE_INTEGER, 1)[0]?.at),
    async drain(opts = {}) {
      const limit = boundedInteger(opts.limit ?? 25, 100);
      const report: DrainReport = { claimed: 0, sent: 0, pending: 0, dead: 0, superseded: 0 };
      while (report.claimed < limit && !opts.signal?.aborted) {
        const held = store.transaction(claim);
        if (!held) break;
        report.claimed++;
        const { key, claimId } = held;
        let attempt: Attempt;
        try {
          attempt = await publish(key, claimId, opts.signal);
        } catch (error) {
          attempt = { verdict: "retry", reason: error instanceof AdmetosError ? error.code : "unavailable" };
        }
        const status = store.transaction((tx) => {
          const time = now();
          if (tx.get(key) === undefined) return "superseded";
          const row = load(tx, key);
          if (row.delivery.nextAttemptAt <= time) return "superseded";
          const delivery = settleDelivery(row.delivery, claimId, attempt.verdict, time, attempt.reason, policy);
          if (!delivery) return "superseded";
          if (delivery.status === "sent") {
            // The permanent operation receipt retains the event id. No payload retention after acknowledgement.
            tx.delete(key);
          } else {
            if (delivery.status === "pending" && attempt.retryAfterMs) {
              delivery.nextAttemptAt = Math.max(delivery.nextAttemptAt, time + Math.min(86_400_000, attempt.retryAfterMs));
            }
            storeDelivery(tx, appId, { ...row, delivery });
          }
          return delivery.status;
        });
        report[status]++;
      }
      return report;
    },
    deadLetters(orgId, opts = {}) {
      const limit = boundedInteger(opts.limit ?? 50, 499);
      return store.transaction((tx) => {
        const page = tx.due(deadQueue(appId, orgId), Number.MAX_SAFE_INTEGER, limit + 1, opts.after);
        const letters = page.slice(0, limit).map(({ key }) => {
          const { event, delivery } = load(tx, key);
          if (event.orgid !== orgId || delivery.status !== "dead") throw new Error("Inconsistent dead letter index");
          return DeadLetter.parse({
            eventId: event.id, type: event.type, subject: event.subject, orgid: event.orgid,
            attempts: delivery.attempts, error: delivery.lastError, failedAt: delivery.deadAt, redrivenAt: delivery.redrivenAt,
          });
        });
        return { letters, ...(page.length > limit ? { next: page[limit - 1] } : {}) };
      });
    },
    redrive(orgId, id) {
      return store.transaction((tx) => {
        const key = deliveryKey(appId, orgId, id);
        if (tx.get(key) === undefined) return false;
        const row = load(tx, key);
        const delivery = redriveDelivery(row.delivery, now());
        if (!delivery || !allowed(tx, row)) return false;
        storeDelivery(tx, appId, { ...row, delivery });
        return true;
      });
    },
  };
}
