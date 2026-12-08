import { EVENT_TYPE_PATTERN, EventEnvelope, PERSON_SCOPES, canonicalJson, matchesFilter, stableHash, type AppManifest } from "@admetos/contracts";
import { createEvent, signWebhook } from "@admetos/sdk";
import type { AppUnderTest } from "./index.js";
import { TEST_ORG, type MockIssuer } from "./issuer.js";

/** What one run of the suite shares between its checks. */
export interface RunContext {
  iss: MockIssuer;
  appId: string;
  manifest: AppManifest;
  /** Run `fn` once per run and key; checks that read one scenario share its outcome. */
  memo<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

/**
 * One rule. `needs` names the adapters it runs with; without them it is
 * skipped, unless `required` says the manifest promises the behaviour, in
 * which case it fails and says which adapter is missing. `notFor` says why
 * the rule does not apply to a manifest (null when it does).
 */
export type Check = {
  id: string;
  needs: (keyof AppUnderTest)[];
  notFor?: (m: AppManifest) => string | null;
  /** What in the manifest makes this check mandatory, as words for the failure ("declares mcp"). */
  required?: (m: AppManifest) => string | null;
  run(app: AppUnderTest, iss: MockIssuer, appId: string, manifest: AppManifest, ctx: RunContext): Promise<string | null>;
};

/** A W3C traceparent: version 00, non-zero trace and span ids. */
export function parseTraceparent(value: string | null | undefined): { traceId: string; spanId: string } | null {
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(value ?? "");
  if (!m || /^0+$/.test(m[1]!) || /^0+$/.test(m[2]!)) return null;
  return { traceId: m[1]!, spanId: m[2]! };
}

/**
 * A sample trace id, the one 0.3.0 gave every delivery. Deliveries no longer
 * share it: each event the suite delivers has a trace of its own
 * (`deliveryTraceId`), so leftover work an earlier delivery started can be
 * told from the reaction to this one.
 */
export const DELIVERY_TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
/** The span that published the event (the envelope's `traceparent`). */
export const PUBLISHER_SPAN_ID = "00f067aa0ba902b7";
/** The bus's span for the webhook `POST` (its `traceparent` header), a child of the publisher's. */
export const DELIVERY_SPAN_ID = "53995c3f42cd8ad8";
/** The shape of an envelope's `traceparent` and of a delivery's header, on the sample trace. */
export const ENVELOPE_TRACEPARENT = `00-${DELIVERY_TRACE_ID}-${PUBLISHER_SPAN_ID}-01`;
export const DELIVERY_TRACEPARENT = `00-${DELIVERY_TRACE_ID}-${DELIVERY_SPAN_ID}-01`;

/**
 * Every trace id the suite has delivered under in this process. Work that
 * carries one of them, other than the delivery at hand, was started by an
 * earlier delivery: an outbox row left behind, drained now on its own trace.
 */
const deliveredTraces = new Set<string>([DELIVERY_TRACE_ID]);
export const isDeliveredTrace = (traceId: string | undefined) => traceId !== undefined && deliveredTraces.has(traceId);

/**
 * The trace a delivery of `event` belongs to. The trace follows the event
 * (specs/events.md: the `POST` is a child span of the envelope's
 * `traceparent`), so a redelivery keeps it. An envelope without one gets a
 * trace derived from its id: one per event, never shared with another.
 */
export function deliveryTraceId(event: unknown): string {
  const e = event !== null && typeof event === "object" ? (event as { id?: unknown; traceparent?: unknown }) : {};
  const carried = parseTraceparent(typeof e.traceparent === "string" ? e.traceparent : undefined);
  if (carried) return carried.traceId;
  return freshTraceId(typeof e.id === "string" ? e.id : JSON.stringify(event));
}

/** A trace id of the suite's own for `key`: the same key, the same id. */
export function freshTraceId(key: string): string {
  return `${stableHash(`conformance-trace:${key}`)}${stableHash(`conformance-span:${key}`)}`;
}

/** Seconds a receiver may accept a signature for, either side of now (specs/events.md). */
export const SIGNATURE_WINDOW_SECONDS = 300;

/**
 * The secret the app verifies this delivery with: its one `webhookSecret`,
 * or, when that is a function, what it answers for the event (the secret of
 * the subscription the bus delivers it under).
 */
export async function secretFor(app: AppUnderTest, event: unknown): Promise<string> {
  const s = app.webhookSecret;
  if (typeof s === "string") return s;
  if (typeof s !== "function") throw new Error("no webhookSecret adapter was supplied");
  const e = EventEnvelope.parse(event);
  // The bus delivers an org's events under that org's subscriptions. A hostile
  // delivery about another org that the app never subscribed in is signed with
  // its own org's secret instead: what an app that checks only the signature sees.
  const secret = (await s(e)) ?? (e.orgid !== TEST_ORG.id ? await s({ ...e, orgid: TEST_ORG.id }) : undefined);
  if (typeof secret !== "string" || !secret) throw new Error(`webhookSecret gave no secret for a ${e.type} delivery in ${e.orgid}: subscribe to it first, as the app does`);
  return secret;
}

/**
 * The event the signature checks sign. With one `webhookSecret`, a fixed
 * event no app subscribes to (any signed delivery verifies). With a secret per
 * subscription, an event of a type the manifest subscribes to, in `TEST_ORG`,
 * so there is a subscription to sign it for; its data is nothing the app
 * expects, and it acknowledges it all the same.
 */
export function signatureEvent(app: AppUnderTest, m: AppManifest): EventEnvelope {
  const type = typeof app.webhookSecret === "function" && m.events.subscribes.length ? concreteType(m.events.subscribes[0]!.filter) : "com.admetos.conformance.task.created";
  const source = `adm://${type.split(".")[2]}`;
  return EventEnvelope.parse(createEvent({ source, type, orgid: TEST_ORG.id, actortype: "system", actorid: "conformance", data: { task: "t1" } }));
}

/** A type a subscription filter matches: the type itself, or one inside a wildcard. */
export function concreteType(filter: string): string {
  if (EVENT_TYPE_PATTERN.test(filter)) return filter;
  // An app wildcard (`com.admetos.*.<entity>.<verb>`): the `*` is one app's place.
  const parts = filter.replace(/\.\*$/, "").split(".").map((p, i) => (i === 2 && p === "*" ? "conformance" : p));
  const fill = ["com", "admetos", "conformance", "conformance", "conformance_probe"];
  const type = [...parts, ...fill.slice(parts.length)].join(".");
  return EVENT_TYPE_PATTERN.test(type) ? type : "com.admetos.conformance.task.created";
}

/** A webhook delivery as the bus sends it: the raw body, signed, with the trace header (a span of the event's own trace). */
export async function delivery(secret: string, event: unknown, opts: { at?: number } = {}): Promise<{ body: string; headers: Record<string, string> }> {
  const body = JSON.stringify(event);
  const traceId = deliveryTraceId(event);
  deliveredTraces.add(traceId);
  return {
    body,
    headers: {
      "admetos-signature": await signWebhook(secret, body, opts.at ?? Math.floor(Date.now() / 1000)),
      "content-type": "application/json",
      traceparent: `00-${traceId}-${DELIVERY_SPAN_ID}-01`,
    },
  };
}

/** HMAC-SHA256 as lowercase hex, to build signature headers the SDK would not. */
export async function hmacHex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Deliver to the app's receiver; resolve its status. */
export async function deliver(app: AppUnderTest, event: unknown, opts: { at?: number } = {}): Promise<number> {
  const d = await delivery(await secretFor(app, event), event, opts);
  return app.receiveWebhook!(d.body, d.headers);
}

export const is2xx = (status: number) => status >= 200 && status < 300;

/** Two states compare equal when their canonical JSON does (keys sorted at every depth). */
export const sameState = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/**
 * The app's snapshot without the keys it names as delivery bookkeeping: what
 * the redelivery and cross-org checks compare. With no `bookkeeping`, the
 * whole snapshot.
 */
export async function domainState(app: AppUnderTest): Promise<unknown> {
  const snapshot = await app.snapshot!();
  if (!app.bookkeeping?.length) return snapshot;
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("bookkeeping names keys of the snapshot, so snapshot must resolve to an object");
  return Object.fromEntries(Object.entries(snapshot).filter(([k]) => !app.bookkeeping!.includes(k)));
}

/** Parse an event an adapter supplied; the problem as text when it is not an envelope. */
export function envelopeOf(input: unknown, what: string): EventEnvelope | string {
  const parsed = EventEnvelope.safeParse(input);
  if (parsed.success) return parsed.data;
  return `${what} is not an event envelope: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(envelope)"} ${i.message}`).join(", ")}`;
}

/** Whether the manifest subscribes to `type`. */
export const subscribesTo = (m: AppManifest, type: string) => m.events.subscribes.some((s) => matchesFilter(s.filter, type));

/** The scopes an installation can grant this app: what it declares, less the scopes that belong to a person. */
export const installableScopes = (m: AppManifest) => m.auth.scopes.filter((s) => !(PERSON_SCOPES as readonly string[]).includes(s));
