import { credential, privateJson } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { isObject } from "./json.js";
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
  const base = serviceBase(opts.baseUrl);
  const token = opts.token;
  return {
    async publish(events: EventEnvelope | EventEnvelope[], options: PublishOptions = {}): Promise<{ accepted: string[] }> {
      const batch = Array.isArray(events) ? events : [events];
      const views = batch.some(e => e.dataschema === RECORD_VIEW_SCHEMA);
      if (views && (options.agentToken !== undefined || batch.some(e => e.dataschema !== RECORD_VIEW_SCHEMA))) {
        throw new TypeError("Use a separate machine publication for complete views");
      }
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (options.agentToken !== undefined) {
        if (!options.agentToken) throw new Error("agentToken is empty");
        if (!credential(options.agentToken)) throw new TypeError("Invalid agent token");
        headers[AGENT_TOKEN_HEADER] = options.agentToken;
      }
      const ids = batch.map((e) => e.id);
      const { status, data } = await privateJson(doFetch, base + (views ? RECORD_VIEW_PATH : "/v1/events"), {
        method: "POST", headers, body: JSON.stringify({ events: batch }),
      }, 256 * 1024, 10_000, { bearer: token });
      if (status < 200 || status >= 300) {
        // The bus sometimes includes input in its diagnostics. Retain only
        // a known classification and the status.
        const detail = status === 401 && data.error === "invalid agent token" ? " invalid agent token" : "";
        throw new Error(`publish failed: ${status}${detail}`);
      }
      const { accepted, deduplicated } = data;
      const matches = Array.isArray(accepted) && accepted.length === ids.length && ids.every((id, index) => {
        const received = accepted[index];
        return typeof received === "string" && received.length > 0 && (id === received ||
          (!views && isObject(deduplicated) && Object.hasOwn(deduplicated, id) && deduplicated[id] === received));
      });
      if (views && (data.viewVersion !== 1 || !matches)) throw new Error("Missing complete view acknowledgement");
      if (!matches) throw new Error("Missing event acknowledgement");
      return data as { accepted: string[] };
    },
  };
}
