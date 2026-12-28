import {
  ADMETOS_ISSUER, DEFAULT_DELIVERY_POLICY, DeadLetter, EVENTS_AUDIENCE, EventEnvelope, GrantRevision,
  RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA, recordViewOf,
  claimDelivery, publishVerdict, redriveDelivery, settleDelivery, type DeliveryPolicy, type PublishVerdict,
} from "@admetos/contracts";
import type { Application } from "./definition.js";
import { basicAuth, machineForm } from "./oauth.js";
import { tokenResult } from "./token-response.js";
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
  /** One scheduled sweep. Counts events. A permanent refusal affects the entire submitted batch. */
  drain(opts?: {
    /** Maximum events claimed across the sweep, 1–100. Defaults to 25. */
    limit?: number;
    /** Compatible adjacent events per request, 1–100. Defaults to one for failure isolation. */
    batchSize?: number;
    signal?: AbortSignal;
  }): Promise<DrainReport>;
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

interface Claim {
  key: string;
  claimId: string;
  grant: GrantRevision;
  envelope: string;
  excluded?: Attempt | "superseded";
}

const MAX_POST_BYTES = 256 * 1024;
const encoder = new TextEncoder();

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

  function load(tx: StoreReader, key: string, raw = tx.get(key)): QueueEntry {
    const row = JSON.parse(raw!) as QueueEntry;
    const event = EventEnvelope.parse(row.event);
    const grant = GrantRevision.parse(row.grant);
    if ((event.dataschema === RECORD_VIEW_SCHEMA && !recordViewOf(event, appId, event.orgid)) ||
        key !== deliveryKey(appId, event.orgid, event.id) || event.actorid !== appId ||
        event.actortype !== "system" || !event.subject || event.source !== "adm://" + appId ||
        event.idempotencykey !== "sdk." + event.id) throw new Error("Unexpected outbox identity");
    return { event, grant, delivery: row.delivery };
  }

  function allowed(tx: StoreReader, row: QueueEntry): boolean {
    const { orgid: orgId, subject, type } = row.event;
    const declared = app.manifest.events.publishes.find((p) => p.type === type);
    if (!declared || (declared.schema === RECORD_VIEW_SCHEMA) !== (row.event.dataschema === RECORD_VIEW_SCHEMA)) return false;
    const stamp = current(tx, Object.freeze({ appId, orgId, subject: subject!, grant: Object.freeze(row.grant) }));
    return sameGrant(row.grant, GrantRevision.safeParse(stamp).data ?? null);
  }

  function claim(tx: Transaction, size: number): Claim[] {
    const time = now();
    const held: Claim[] = [];
    let first: QueueEntry | undefined;
    let bytes = '{"events":[]}'.length;
    for (const { key } of tx.due(queue, time, size)) {
      const row = load(tx, key);
      // Never skip an intervening owner or mix a redrive with unrelated attempts.
      if (first && (first.event.orgid !== row.event.orgid || first.event.type !== row.event.type ||
          first.event.dataschema !== row.event.dataschema || !sameGrant(first.grant, row.grant) ||
          row.delivery.redrivenAt !== undefined)) break;
      first ??= row;
      const envelope = JSON.stringify(row.event);
      bytes += encoder.encode(envelope).length + (held.length ? 1 : 0);
      if (bytes > MAX_POST_BYTES && held.length) break;
      const claimId = crypto.randomUUID();
      const delivery = claimDelivery(row.delivery, time, claimId, policy);
      if (!delivery) throw new Error("Inconsistent outbox index");
      storeDelivery(tx, appId, { ...row, delivery });
      const item: Claim = { key, claimId, grant: row.grant, envelope };
      if (bytes > MAX_POST_BYTES) item.excluded = { verdict: "dead", reason: "payload_too_large" };
      held.push(item);
      if (delivery.redrivenAt !== undefined) break;
    }
    return held;
  }

  function owned(tx: StoreReader, item: Claim, time: number): QueueEntry | undefined {
    const raw = tx.get(item.key);
    if (raw === undefined) return;
    const row = load(tx, item.key, raw);
    if (row.delivery.claimId !== item.claimId || row.delivery.nextAttemptAt <= time) return;
    if (!sameGrant(item.grant, row.grant) || item.envelope !== JSON.stringify(row.event)) {
      throw new Error("Claimed envelope changed");
    }
    return row;
  }

  // Check each row independently. Retire an excluded row under its own verdict,
  // even if its peers receive an unrelated network or authorization failure.
  function eligible(held: Claim[]) {
    return store.transaction((tx) => {
      const events: EventEnvelope[] = [];
      const time = now();
      let expires = Infinity;
      for (const item of held) {
        if (item.excluded) continue;
        const row = owned(tx, item, time);
        if (!row) { item.excluded = "superseded"; continue; }
        try {
          if (!allowed(tx, row)) {
            item.excluded = { verdict: "dead", reason: "grant_changed" };
            continue;
          }
        } catch {
          item.excluded = { verdict: "retry", reason: "access_unavailable" };
          continue;
        }
        events.push(row.event);
        expires = Math.min(expires, row.delivery.nextAttemptAt);
      }
      return expires <= now() ? [] : events;
    });
  }

  async function publish(held: Claim[], signal?: AbortSignal): Promise<Attempt> {
    const first = eligible(held)[0];
    if (!first) return { verdict: "retry", reason: "expired_claim" };
    const token = await postOnce(http, {
      operation: "token", url: issuer + "/oauth2/token", authorization: auth, signal, traceparent: first.traceparent,
      body: machineForm({ org: first.orgid, resource: EVENTS_AUDIENCE, scopes: ["events:publish"] }).toString(),
    });
    if (token.status !== 200) {
      const verdict = publishVerdict(token.status);
      return { verdict: verdict === "published" ? "retry" : verdict, reason: "token_http_" + token.status, retryAfterMs: token.retryAfterMs };
    }
    const data = isObject(token.data) && tokenResult(token.data, "client_credentials");
    // This request asked for a single publish-only credential. Never forward
    // a wider grant, an unexpected refresh token or a contradictory success.
    if (!data || data.access_token.length > 16384 || data.scope !== "events:publish") {
      return { verdict: "retry", reason: "invalid_token_response" };
    }
    const events = eligible(held);
    if (!events.length) return { verdict: "retry", reason: "expired_claim" };
    const views = first.dataschema === RECORD_VIEW_SCHEMA;
    const response = await postOnce(http, {
      operation: "publish", url: bus + (views ? RECORD_VIEW_PATH : "/v1/events"), authorization: "Bearer " + data.access_token, signal,
      traceparent: events[0]!.traceparent, body: JSON.stringify({ events }),
    });
    const verdict = publishVerdict(response.status, response.data);
    if (verdict === "published") {
      const ids = isObject(response.data) && response.data.accepted;
      if ((views && (!isObject(response.data) || response.data.viewVersion !== 1)) ||
          !Array.isArray(ids) || ids.length !== events.length || events.some((event, index) => ids[index] !== event.id)) {
        return { verdict: "retry", reason: "missing_acknowledgement" };
      }
      return { verdict };
    }
    return { verdict, reason: "events_http_" + response.status, retryAfterMs: response.retryAfterMs };
  }

  function settle(tx: Transaction, item: Claim, shared: Attempt, time: number) {
    if (item.excluded === "superseded") return "superseded";
    const row = owned(tx, item, time);
    if (!row) return "superseded";
    const attempt = item.excluded ?? shared;
    const delivery = settleDelivery(row.delivery, item.claimId, attempt.verdict, time, attempt.reason, policy);
    if (!delivery) return "superseded";
    if (delivery.status === "sent") {
      // The operation receipt retains the event id. Discard the acknowledged envelope.
      tx.delete(item.key);
    } else {
      if (delivery.status === "pending" && attempt.retryAfterMs) {
        delivery.nextAttemptAt = Math.max(delivery.nextAttemptAt, time + Math.min(86_400_000, attempt.retryAfterMs));
      }
      storeDelivery(tx, appId, { ...row, delivery });
    }
    return delivery.status;
  }

  return {
    nextAttemptAt: () => store.transaction((tx) => tx.due(queue, Number.MAX_SAFE_INTEGER, 1)[0]?.at),
    async drain(opts = {}) {
      const limit = boundedInteger(opts.limit ?? 25, 100);
      const batchSize = boundedInteger(opts.batchSize ?? 1, 100);
      const report: DrainReport = { claimed: 0, sent: 0, pending: 0, dead: 0, superseded: 0 };
      while (report.claimed < limit && !opts.signal?.aborted) {
        const held = store.transaction((tx) => claim(tx, Math.min(batchSize, limit - report.claimed)));
        if (!held.length) break;
        report.claimed += held.length;
        let attempt: Attempt;
        try {
          attempt = await publish(held, opts.signal);
        } catch (error) {
          attempt = { verdict: "retry", reason: error instanceof AdmetosError ? error.code : "unavailable" };
        }
        const outcomes = store.transaction((tx) => {
          const time = now();
          return held.map((item) => settle(tx, item, attempt, time));
        });
        for (const status of outcomes) report[status]++;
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
