import { EventEnvelope, formatOriginChain, stableHash } from "@admetos/contracts";
import { recordingBus, untracedRequests, type RecordingBus } from "./bus.js";
import {
  DELIVERY_SPAN_ID,
  DELIVERY_TRACE_ID,
  ENVELOPE_TRACEPARENT,
  PUBLISHER_SPAN_ID,
  delivery,
  envelopeOf,
  parseTraceparent,
  subscribesTo,
  type Check,
  type RunContext,
} from "./check.js";
import type { AppUnderTest } from "./index.js";

/**
 * The outbound half: what an app sends when an event makes it act. Event
 * safety (ADR 0024: a stable idempotency key, the cause, the hop count) and
 * trace context (ADR 0021), read off a recording fake of the platform.
 */

/** The trigger's hop: deep enough that a reaction resetting it to 0 or 1 shows. */
const TRIGGER_HOP = 2;
const ORIGIN_ID = "evt_conformance_origin";

interface Reaction {
  trigger: EventEnvelope;
  bus: RecordingBus;
  /** Index into `bus.sent` where the redelivery's attempts start. */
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
    const parsed = EventEnvelope.safeParse({ ...e, hopcount: TRIGGER_HOP, correlationid: ORIGIN_ID, originchain: formatOriginChain(chain), causationid: "evt_conformance_relay", traceparent: ENVELOPE_TRACEPARENT });
    if (!parsed.success) return `inboundEvent cannot carry a causal chain: ${parsed.error.message}`;
    const trigger = parsed.data;
    const bus = recordingBus({ app: ctx.appId });
    bus.failNext(1);
    const first = await delivery(app.webhookSecret!, trigger);
    await app.react!(first.body, first.headers, { fetch: bus.fetch, eventsUrl: bus.eventsUrl }).catch(() => undefined);
    const redeliveredAt = bus.sent.length;
    const again = await delivery(app.webhookSecret!, trigger, { at: Math.floor(Date.now() / 1000) - 5 });
    await app.react!(again.body, again.headers, { fetch: bus.fetch, eventsUrl: bus.eventsUrl }).catch(() => undefined);
    if (!bus.sent.length) return "the reaction published nothing through the fake bus: react must publish through platform.fetch to platform.eventsUrl";
    return { trigger, bus, redeliveredAt };
  });
}

const OUTBOUND = ["react", "inboundEvent", "webhookSecret"] as const satisfies (keyof AppUnderTest)[];

const field = (r: Reaction, pattern: RegExp) => r.bus.reactionProblems(r.trigger).filter((p) => pattern.test(p));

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
      const keysOf = (from: number, to: number) => new Set(r.bus.sent.slice(from, to).map((s) => (s.event as EventEnvelope).idempotencykey!));
      const first = keysOf(0, r.redeliveredAt);
      const fresh = [...keysOf(r.redeliveredAt, r.bus.sent.length)].filter((k) => !first.has(k));
      if (first.size && fresh.length) return `the redelivered trigger produced new keys (${fresh.join(", ")}); derive the key from the trigger, not the attempt`;
      if (!r.bus.stored.length) return `no reaction was stored: the publish the bus failed was never sent again${r.bus.refusals.length ? ` (refused: ${r.bus.refusals.join("; ")})` : ""}`;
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
      const bad = untracedRequests(r.bus.requests);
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
      const problems: string[] = [];
      const continues = (tp: string | undefined) => {
        const t = parseTraceparent(tp);
        return t !== null && t.traceId === DELIVERY_TRACE_ID && t.spanId !== DELIVERY_SPAN_ID && t.spanId !== PUBLISHER_SPAN_ID;
      };
      for (const q of r.bus.requests) if (parseTraceparent(q.headers.traceparent) && !continues(q.headers.traceparent)) problems.push(`${q.method} ${q.url} carries ${q.headers.traceparent}`);
      for (const e of r.bus.stored) if (!continues(e.traceparent)) problems.push(`event ${e.type} carries ${e.traceparent ?? "no traceparent"}`);
      return problems.length ? `not a new span of trace ${DELIVERY_TRACE_ID}: ${problems.join("; ")}` : null;
    },
  },
];
