import { PRIVATE_FETCH } from "./http.js";
import { AGENT_TOKEN_HEADER, EventEnvelope, MAX_INLINE_DATA_BYTES, RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA, dataBytes, type EventEnvelopeInput } from "@admetos/contracts";

/** Time-sortable id: 48-bit ms timestamp + 80 random bits, Crockford base32 (ULID layout). */
const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function eventId(now = Date.now()): string {
  let ts = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    ts = B32[t % 32] + ts;
    t = Math.floor(t / 32);
  }
  const rand = crypto.getRandomValues(new Uint8Array(16));
  let r = "";
  for (let i = 0; i < 16; i++) r += B32[rand[i]! % 32];
  return ts + r;
}

export type NewEvent = Omit<EventEnvelopeInput, "specversion" | "id" | "time" | "datacontenttype"> & {
  id?: string;
  time?: string;
};

/**
 * The current trace's `traceparent` (this span), when `@admetos/sdk/trace` is
 * loaded and a trace is active (`withTrace`, `inTrace`, `runWithTrace`).
 * Read through a global the trace module registers, so this entry point does
 * not import `node:async_hooks` itself.
 */
function activeTraceparent(): string | undefined {
  const read = (globalThis as Record<symbol, unknown>)[Symbol.for("@admetos/sdk/trace.currentTraceparent")];
  return typeof read === "function" ? (read as () => string | undefined)() : undefined;
}

/**
 * Build and validate an envelope. Throws if it would not be accepted by the bus.
 * Inside a trace, the envelope carries it as `traceparent` (the current span,
 * so the same trace always yields the same value) unless `input.traceparent`
 * is given; the bus then sends it on with each webhook.
 */
export function createEvent(input: NewEvent): EventEnvelope {
  if (input.data !== undefined && dataBytes(input.data) > MAX_INLINE_DATA_BYTES) {
    throw new Error(`event data exceeds ${MAX_INLINE_DATA_BYTES} bytes; store it and send dataref`);
  }
  const traceparent = input.traceparent ?? activeTraceparent();
  return EventEnvelope.parse({
    specversion: "1.0",
    id: input.id ?? eventId(),
    time: input.time ?? new Date().toISOString(),
    ...input,
    ...(traceparent ? { traceparent } : {}),
  });
}

export interface EventsClientOptions {
  /** e.g. https://events.admetos.org */
  baseUrl: string;
  /** An Admetos access token carrying events:publish, or an adm_ app key. */
  token: string | (() => Promise<string>);
  fetch?: typeof fetch;
}

export interface PublishOptions {
  /**
   * The Admetos agent token the app received for the action these events
   * report (ADR 0019). With it, an app's machine token may publish
   * `actortype: agent` with `actorid` = that token's agent id; the bus
   * verifies it for the app's own audience and the token's org. Send it while
   * it is still valid (agent tokens live 5 minutes), and one agent per
   * request. It travels as a header and is never stored in the event.
   */
  agentToken?: string;
}

/** Thin client for the event bus. Publishing is idempotent on event id. */
export function eventsClient(opts: EventsClientOptions) {
  const doFetch = opts.fetch ?? fetch;
  const token = async () => (typeof opts.token === "string" ? opts.token : opts.token());
  return {
    async publish(events: EventEnvelope | EventEnvelope[], options: PublishOptions = {}): Promise<{ accepted: string[] }> {
      const batch = Array.isArray(events) ? events : [events];
      const views = batch.some(e => e.dataschema === RECORD_VIEW_SCHEMA);
      if (views && (options.agentToken !== undefined || batch.some(e => e.dataschema !== RECORD_VIEW_SCHEMA))) {
        throw new TypeError("Use a separate machine publication for complete views");
      }
      const headers: Record<string, string> = { authorization: `Bearer ${await token()}`, "content-type": "application/json" };
      if (options.agentToken !== undefined) {
        if (!options.agentToken) throw new Error("agentToken is empty");
        headers[AGENT_TOKEN_HEADER] = options.agentToken;
      }
      const res = await doFetch(opts.baseUrl + (views ? RECORD_VIEW_PATH : "/v1/events"), {
        method: "POST",
        ...PRIVATE_FETCH,
        headers,
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`publish failed: ${res.status} ${await res.text()}`);
      const response = (await res.json()) as { accepted: string[]; viewVersion?: number };
      if (views && (response?.viewVersion !== 1 || !Array.isArray(response.accepted) ||
          response.accepted.length !== batch.length || batch.some((e, i) => e.id !== response.accepted[i]))) {
        throw new Error("Missing complete view acknowledgement");
      }
      return response;
    },
  };
}
