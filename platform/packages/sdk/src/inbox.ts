import {
  EventEnvelope, TypeFilter, WebhookId, WEBHOOK_SIGNATURE_HEADER, WEBHOOK_SUBSCRIPTION_HEADER, appFromType, argumentsHash,
  assertPublisherOwnsEvent, filterCovers, matchesFilter, mayReceiveEvent, type AppManifest, type GrantRevision,
} from "@admetos/contracts";
import type { OwnerAlarms } from "./alarms.js";
import { locateInbox, reduceEvent, synchronous, type InboxRouter } from "./inbox-reduction.js";
export type { InboxAddress, InboxOwner, InboxRouter } from "./inbox-reduction.js";
import { SECURITY_HEADERS } from "./headers.js";
import type { AtomicStore, StoreReader, Transaction } from "./storage.js";
import {
  AdmetosError, boundedInteger, deadline, isObject, parseJson, readBody, requestJson, serviceBase,
  type CallOptions, type ClientOptions,
} from "./transport.js";
import { freshSignature } from "./webhook-signature.js";
import { verifyWebhook } from "./webhooks.js";

export interface SubscriptionKey {
  /** Bind a staged key to its exact public selector and delivery endpoint. */
  subscriptionId?: string;
  appId?: string;
  endpoint?: string;
  /** The local lifetime that owns this secret. A new installation gets a new one. */
  installationId: string;
  orgId: string;
  filter: string;
  secret: string;
}

export interface InboxOptions {
  manifest: AppManifest;
  endpoint: string;
  store: AtomicStore;
  /** The coordinator for this store and app. Only authenticated events reach the producer guard. */
  alarms?: Pick<OwnerAlarms, "protect">;
  /** Logical consumer within the app. Overlapping subscriptions normally share it. */
  consumer?: string;
  /** Unverified lookup hints only. Read the matching secret without making any change. */
  lookup(hint: { orgId: string; type: string; subscriptionId?: string; signal: AbortSignal }): SubscriptionKey | null | Promise<SubscriptionKey | null>;
  /** Read the local lifetime in the transaction. Bind it to this secret. */
  current(tx: StoreReader, orgId: string): GrantRevision | null;
  /** Only synchronous local changes. An exception rolls back both effects and deduplication. */
  apply(tx: Transaction, event: EventEnvelope): void;
  timeoutMs?: number;
}

function reply(status: number): Response {
  return new Response(null, { status, headers: { ...SECURITY_HEADERS, "cache-control": "no-store" } });
}

function shape(raw: unknown): EventEnvelope | undefined {
  const event = EventEnvelope.safeParse(raw);
  if (!event.success) return;
  try { assertPublisherOwnsEvent(appFromType(event.data.type), event.data); }
  catch { return; }
  return event.data;
}

export type RoutedInboxOptions = Omit<InboxOptions, "store" | "alarms"> & InboxRouter;

/** At-least-once delivery, one transaction per (app, consumer, workspace, event). */
export function webhookInbox(options: InboxOptions | RoutedInboxOptions) {
  const { manifest, lookup, current, apply } = options;
  const locate = locateInbox(options);
  const endpoint = new URL(options.endpoint).href;
  const consumer = options.consumer ?? "app";
  const filters = manifest.events.subscribes.filter((s) => new URL(s.endpoint).href === endpoint);
  if (!filters.length || !manifest.auth.scopes.includes("events:subscribe") || !consumer || consumer.length > 128) {
    throw new TypeError("Expected a declared subscription and consumer");
  }
  const exact = new Set(filters.map(s => s.filter));
  const timeout = boundedInteger(options.timeoutMs ?? 5_000, 120_000);

  async function receive(request: Request, signal: AbortSignal) {
    if (request.url !== endpoint) return reply(404);
    if (request.method !== "POST") return reply(405);
    if (!/^application\/(?:cloudevents\+)?json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return reply(415);
    const signature = request.headers.get(WEBHOOK_SIGNATURE_HEADER);
    // Refuse obviously unusable fields before touching the vault. Recheck
    // freshness after I/O as part of verifying the signature itself.
    try { freshSignature(signature); }
    catch { return reply(401); }
    const id = request.headers.get(WEBHOOK_SUBSCRIPTION_HEADER);
    if (id !== null && !WebhookId.safeParse(id).success) return reply(401);
    let raw: string;
    let message: unknown;
    try {
      raw = await readBody(request, 512 * 1024, signal);
      message = parseJson(raw);
    } catch (error) {
      return reply(error instanceof AdmetosError && error.code === "payload_too_large" ? 413 : 400);
    }
    if (!isObject(message) || typeof message.orgid !== "string" || message.orgid.length > 128 ||
        typeof message.type !== "string" || message.type.length > 200) return reply(400);
    const key = await lookup({ orgId: message.orgid, type: message.type, ...(id !== null && { subscriptionId: id }), signal });
    if (!key?.secret || !key.installationId || key.orgId !== message.orgid ||
        (key.subscriptionId !== undefined && key.subscriptionId !== id) ||
        (key.appId !== undefined && key.appId !== manifest.id) ||
        (key.endpoint !== undefined && key.endpoint !== endpoint) ||
        !TypeFilter.safeParse(key.filter).success || (!exact.has(key.filter) && !filters.some(s => filterCovers(s.filter, key.filter))) ||
        !matchesFilter(key.filter, message.type)) return reply(401);
    const { installationId } = key;
    try { await verifyWebhook(key.secret, raw, signature); }
    catch { return reply(401); }
    const event = shape(message);
    if (!event) return reply(400);
    if (!mayReceiveEvent(manifest.id, event.type)) return reply(403);
    const digest = await argumentsHash(message);
    signal.throwIfAborted();
    const { store, alarms } = locate(event);
    const commit = () => store.transaction(tx => reduceEvent(
      tx, manifest.id, consumer, event, digest,
      () => synchronous(current(tx, event.orgid))?.installationId === installationId,
      apply, signal,
    ));
    const result = alarms ? await alarms.protect(commit) : commit();
    return reply(result === "conflict" ? 409 : result === "withdrawn" ? 403 : 204);
  }

  return {
    async fetch(request: Request) {
      try { return await deadline(timeout, request.signal, (signal) => receive(request, signal)); }
      catch { return reply(503); }
    },
  };
}

export interface EventQuery extends CallOptions {
  filter?: string;
  /** Opaque id of the last acknowledged page, scoped to this workspace and query. */
  after?: string;
  limit?: number;
}

export interface EventPage {
  events: EventEnvelope[];
  next: string | null;
}

/** Pull the workspace log in bus order. Save next only after applying the page. */
export function eventReader(options: ClientOptions & { orgId: string; baseUrl?: string }) {
  const opts = { ...options };
  const base = serviceBase(opts.baseUrl ?? "https://events.admetos.org");
  if (!opts.orgId || opts.orgId.length > 128) throw new AdmetosError("invalid_argument");
  async function page(query: EventQuery = {}): Promise<EventPage> {
    const { after, filter, signal, timeoutMs, traceparent } = query;
    const limit = boundedInteger(query.limit ?? 100, 500);
    const params = new URLSearchParams({ limit: String(limit) });
    if (after !== undefined) {
      if (typeof after !== "string" || !after || after.length > 128) throw new AdmetosError("invalid_argument");
      params.set("after", after);
    }
    if (filter !== undefined) {
      if (!TypeFilter.safeParse(filter).success) throw new AdmetosError("invalid_argument");
      params.set("type", filter);
    }
    const data = await requestJson(opts, { url: base + "/v1/events?" + params, operation: "events", signal, timeoutMs, traceparent });
    if (!isObject(data) || !Array.isArray(data.events) || data.events.length > limit ||
        !(data.next === null || (typeof data.next === "string" && data.next.length > 0 && data.next.length <= 128)) ||
        (data.events.length && (!data.next || data.next === after))) throw new AdmetosError("invalid_response", true);
    const events = data.events.map((raw) => {
      const event = shape(raw);
      if (!event || event.orgid !== opts.orgId || (filter && !matchesFilter(filter, event.type))) throw new AdmetosError("invalid_response", true);
      return event;
    });
    return { events, next: data.next };
  }
  async function* pages(query: EventQuery & { maxPages?: number } = {}): AsyncIterableIterator<EventPage> {
    const max = boundedInteger(query.maxPages ?? 100, 1000);
    const visited = new Set<string>();
    const opts = { ...query };
    let after = opts.after;
    if (after) visited.add(after);
    for (let n = 0; n < max; n++) {
      const result = await page({ ...opts, after });
      const { next } = result;
      if (next === null || next === after) return;
      if (visited.has(next)) throw new AdmetosError("invalid_response", true);
      // The service may hide every event on a page yet advance the cursor.
      visited.add(next);
      yield result;
      after = next;
    }
    throw new AdmetosError("capacity_exhausted", true);
  }
  return { page, pages };
}
