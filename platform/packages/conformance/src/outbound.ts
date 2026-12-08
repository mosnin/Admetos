import { EventEnvelope, formatOriginChain, stableHash } from "@admetos/contracts";
import { recordingBus, untracedRequests, type RecordedRequest, type RecordingBus } from "./bus.js";
import {
  DELIVERY_SPAN_ID,
  PUBLISHER_SPAN_ID,
  delivery,
  envelopeOf,
  freshTraceId,
  installableScopes,
  isDeliveredTrace,
  parseTraceparent,
  secretFor,
  subscribesTo,
  type Check,
  type RunContext,
} from "./check.js";
import type { AppUnderTest, Attribution } from "./index.js";

/**
 * The outbound half: what an app sends when an event makes it act. Event
 * safety (ADR 0024: a stable idempotency key, the cause, the hop count) and
 * trace context (ADR 0021), read off a recording fake of the platform.
 */

/** The trigger's hop: deep enough that a reaction resetting it to 0 or 1 shows. */
const TRIGGER_HOP = 2;
const ORIGIN_ID = "evt_conformance_origin";

/** Keep a reaction's events: those that name the trigger as their cause. For `publish`, every event. */
export const byCausation: Attribution = (event, trigger) => trigger === undefined || event.causationid === trigger.id;

/** Keep the events about these records (their `subject`, a URN), or about the records `subjects(trigger)` names. */
export function bySubject(subjects: readonly string[] | ((trigger: EventEnvelope | undefined) => readonly string[])): Attribution {
  return (event, trigger) => event.subject !== undefined && (typeof subjects === "function" ? subjects(trigger) : subjects).includes(event.subject);
}

/** What a reaction or a publish sent, narrowed to the work under test. */
interface Window {
  sent: RecordingBus["sent"];
  stored: EventEnvelope[];
  requests: RecordedRequest[];
  /** Events sent that were left out as not this work. */
  ignored: number;
}

const traceOf = (traceparent: string | undefined) => parseTraceparent(traceparent)?.traceId;

/**
 * What a reaction (`trigger` set) or a publish sent, less work an earlier
 * delivery started. With `attribute`, the events it names. Without it, every
 * event but those left over: on the trace of another delivery of the run and
 * caused by something other than this trigger (for a publish, by anything),
 * such as outbox rows earlier deliveries queued. A publish request counts
 * when it carried an event that does. Any other request (a token, a
 * subscription) counts for a publish; for a reaction, unless it carries
 * another delivery's trace (one with no trace, or a trace no delivery
 * started, still counts). For a reaction with `attribute`, it also does not
 * count when it carries a trace only work the attribution left out carries:
 * an outbox that mints one token for a drain, on the trace of its oldest
 * row, mints it for that row, whoever queued it. A trace anything counted
 * also carries, the trigger's included, is never left out this way.
 */
function windowOf(bus: RecordingBus, attribute: Attribution | undefined, trigger: EventEnvelope | undefined): Window {
  const own = traceOf(trigger?.traceparent);
  const earlier = (traceparent: string | undefined) => {
    const t = traceOf(traceparent);
    return t !== own && isDeliveredTrace(t);
  };
  const keep = (e: EventEnvelope) => (attribute ? attribute(e, trigger) : !(earlier(e.traceparent) && e.causationid !== undefined && e.causationid !== trigger?.id));
  const mine = (event: unknown) => {
    const e = EventEnvelope.safeParse(event);
    // An envelope the bus refused is shown, never hidden: it is this work's until shown otherwise.
    return !e.success || keep(e.data);
  };
  const sent = bus.sent.filter((s) => mine(s.event));
  const stored = bus.stored.filter(keep);
  const kept = new Set(sent.map((s) => s.request));
  const publishes = new Set(bus.sent.map((s) => s.request));
  const leftOut = attribute && trigger ? excludedTraces(bus, sent, stored, own) : new Set<string>();
  return {
    sent,
    stored,
    requests: bus.requests.filter((q, i) => {
      if (publishes.has(i)) return kept.has(i);
      const t = traceOf(q.headers.traceparent);
      return !(trigger && earlier(q.headers.traceparent)) && !(t !== undefined && leftOut.has(t));
    }),
    ignored: bus.sent.length - sent.length,
  };
}

/** The traces only events the attribution left out carry: on their envelopes or the publish requests that sent them. */
function excludedTraces(bus: RecordingBus, sent: RecordingBus["sent"], stored: EventEnvelope[], own: string | undefined): Set<string> {
  const envelopeTrace = (event: unknown) => {
    const tp = (event as { traceparent?: unknown } | null)?.traceparent;
    return traceOf(typeof tp === "string" ? tp : undefined);
  };
  const tracesOf = (s: RecordingBus["sent"][number]) => [envelopeTrace(s.event), traceOf(bus.requests[s.request]?.headers.traceparent)];
  const counted = new Set([own, ...sent.flatMap(tracesOf), ...stored.map((e) => traceOf(e.traceparent))]);
  const keptSent = new Set(sent);
  const keptStored = new Set(stored);
  const out = new Set<string>();
  const add = (t: string | undefined) => {
    if (t !== undefined && !counted.has(t)) out.add(t);
  };
  for (const s of bus.sent) if (!keptSent.has(s)) tracesOf(s).forEach(add);
  for (const e of bus.stored) if (!keptStored.has(e)) add(traceOf(e.traceparent));
  return out;
}

interface Reaction {
  trigger: EventEnvelope;
  bus: RecordingBus;
  /** What the reaction sent: everything, or what `attribute` names. */
  window: Window;
  /** Index into `window.sent` where the redelivery's attempts start. */
  redeliveredAt: number;
}

/**
 * One trigger, delivered twice: the first time the bus answers the first
 * publish 503 (so the app retries or the delivery fails), the second time it
 * is a redelivery of the same event. Shared by every outbound check in a run.
 */
function reaction(app: AppUnderTest, ctx: RunContext): Promise<Reaction | string> {
  return ctx.memo("reaction", async () => {
    const e = envelopeOf(await app.inboundEvent!(), "inboundEvent");
    if (typeof e === "string") return e;
    if (!subscribesTo(ctx.manifest, e.type)) return `inboundEvent type ${e.type} is not in events.subscribes`;
    const chain = [
      { actortype: "user" as const, actorid: "usr_conformance_origin", fingerprint: stableHash("conformance-origin") },
      { actortype: "agent" as const, actorid: "agt_conformance_relay", fingerprint: stableHash("conformance-relay") },
    ];
    // A trace of the trigger's own, which no other delivery of the run carries.
    const traceparent = `00-${freshTraceId(`trigger:${e.id}`)}-${PUBLISHER_SPAN_ID}-01`;
    const parsed = EventEnvelope.safeParse({ ...e, hopcount: TRIGGER_HOP, correlationid: ORIGIN_ID, originchain: formatOriginChain(chain), causationid: "evt_conformance_relay", traceparent });
    if (!parsed.success) return `inboundEvent cannot carry a causal chain: ${parsed.error.message}`;
    const trigger = parsed.data;
    const bus = platformBus(ctx);
    const platform = { fetch: bus.fetch, eventsUrl: bus.eventsUrl, issuer: ctx.iss.issuer };
    bus.failNext(1);
    const secret = await secretFor(app, trigger);
    const first = await delivery(secret, trigger);
    await app.react!(first.body, first.headers, platform).catch(() => undefined);
    const firstSent = windowOf(bus, app.attribute, trigger).sent.length;
    const again = await delivery(secret, trigger, { at: Math.floor(Date.now() / 1000) - 5 });
    await app.react!(again.body, again.headers, platform).catch(() => undefined);
    if (!bus.sent.length) return "the reaction published nothing through the fake bus: react must publish through platform.fetch to platform.eventsUrl";
    const window = windowOf(bus, app.attribute, trigger);
    if (!window.sent.length) return app.attribute ? `the app sent ${window.ignored} events while reacting, and attribute named none of them as the reaction` : `the app sent ${window.ignored} events while reacting, all on earlier deliveries' traces with other causes: none of them is the reaction`;
    return { trigger, bus, window, redeliveredAt: firstSent };
  });
}

/** A fake platform for this app: its namespace on the bus, the run's issuer, the scopes an installation grants it. */
function platformBus(ctx: RunContext): RecordingBus {
  const installable = installableScopes(ctx.manifest);
  return recordingBus({ app: ctx.appId, issuer: ctx.iss.issuer, ...(installable.length ? { scopes: installable } : {}) });
}

/** The app's own calls, made once per run with no delivery behind them. */
function selfInitiated(app: AppUnderTest, ctx: RunContext): Promise<Window> {
  return ctx.memo("publish", async () => {
    const bus = platformBus(ctx);
    await app.publish!({ fetch: bus.fetch, eventsUrl: bus.eventsUrl, issuer: ctx.iss.issuer });
    return windowOf(bus, app.attribute, undefined);
  });
}

const OUTBOUND = ["react", "inboundEvent", "webhookSecret"] as const satisfies (keyof AppUnderTest)[];

const field = (r: Reaction, pattern: RegExp) => r.bus.reactionProblems(r.trigger, 0, r.window.sent).filter((p) => pattern.test(p));

export const OUTBOUND_CHECKS: Check[] = [
  {
    // Every reaction carries a key, and a retry or a redelivery sends the same keys, so the bus stores it once.
    id: "events.idempotency-key-stable",
    needs: [...OUTBOUND],
    async run(app, _iss, _appId, _m, ctx) {
      const r = await reaction(app, ctx);
      if (typeof r === "string") return r;
      const missing = field(r, /: no idempotencykey$/);
      if (missing.length) return missing.join("; ");
      const keysOf = (from: number, to: number) => new Set(r.window.sent.slice(from, to).map((s) => (s.event as EventEnvelope).idempotencykey!));
      const first = keysOf(0, r.redeliveredAt);
      const fresh = [...keysOf(r.redeliveredAt, r.window.sent.length)].filter((k) => !first.has(k));
      if (first.size && fresh.length) return `the redelivered trigger produced new keys (${fresh.join(", ")}); derive the key from the trigger, not the attempt`;
      if (!r.window.stored.length) return `no reaction was stored: the publish the bus failed was never sent again${r.bus.refusals.length ? ` (refused: ${r.bus.refusals.join("; ")})` : ""}`;
      return null;
    },
  },
  {
    id: "events.cause-carried",
    needs: [...OUTBOUND],
    async run(app, _iss, _appId, _m, ctx) {
      const r = await reaction(app, ctx);
      if (typeof r === "string") return r;
      const problems = field(r, /: (causationid|correlationid) /);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    id: "events.hop-not-lowered",
    needs: [...OUTBOUND],
    async run(app, _iss, _appId, _m, ctx) {
      const r = await reaction(app, ctx);
      if (typeof r === "string") return r;
      const problems = field(r, /: hopcount /);
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    id: "trace.outbound-traceparent",
    needs: [...OUTBOUND],
    async run(app, _iss, _appId, _m, ctx) {
      const r = await reaction(app, ctx);
      if (typeof r === "string") return r;
      const bad = untracedRequests(r.window.requests);
      return bad.length ? `no valid traceparent on ${bad.join(", ")}` : null;
    },
  },
  {
    // The delivery's trace id goes on, under a span of the app's own, on every call and every event it publishes.
    id: "trace.inbound-continued",
    needs: [...OUTBOUND],
    async run(app, _iss, _appId, _m, ctx) {
      const r = await reaction(app, ctx);
      if (typeof r === "string") return r;
      const own = traceOf(r.trigger.traceparent)!;
      const problems: string[] = [];
      const continues = (tp: string | undefined) => {
        const t = parseTraceparent(tp);
        return t !== null && t.traceId === own && t.spanId !== DELIVERY_SPAN_ID && t.spanId !== PUBLISHER_SPAN_ID;
      };
      const which = (tp: string | undefined) => (traceOf(tp) !== own && isDeliveredTrace(traceOf(tp)) ? `${tp} (an earlier delivery's trace)` : tp ?? "no traceparent");
      for (const q of r.window.requests) if (parseTraceparent(q.headers.traceparent) && !continues(q.headers.traceparent)) problems.push(`${q.method} ${q.url} carries ${which(q.headers.traceparent)}`);
      for (const e of r.window.stored) if (!continues(e.traceparent)) problems.push(`event ${e.type} carries ${which(e.traceparent)}`);
      return problems.length ? `not a new span of trace ${own}, the delivery's: ${problems.join("; ")}` : null;
    },
  },
  {
    // With no delivery to continue, the app starts a trace of its own: every call it makes to Admetos still carries one.
    id: "trace.self-initiated-traceparent",
    needs: ["publish"],
    async run(app, _iss, _appId, _m, ctx) {
      const bus = await selfInitiated(app, ctx);
      if (!bus.requests.length) return "publish made no calls through platform.fetch: run the app's own publish (and subscription and token calls) through it";
      const bad = untracedRequests(bus.requests);
      if (bad.length) return `no valid traceparent on ${bad.join(", ")}`;
      const reused = bus.requests.filter((q) => isDeliveredTrace(traceOf(q.headers.traceparent)));
      return reused.length ? `${reused.map((q) => `${q.method} ${q.url}`).join(", ")} continue a delivery's trace, but no delivery started this work` : null;
    },
  },
];
