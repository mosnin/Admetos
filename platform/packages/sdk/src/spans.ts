/**
 * Spans, sampled and exported over OTLP/HTTP JSON to any collector (ADR 0029).
 * No vendor SDK and no OpenTelemetry dependency: a span is a plain record, the
 * wire format is the OTLP JSON encoding, and the exporter is one `fetch`.
 *
 * Off unless configured: with no recorder installed nothing is recorded,
 * queued or sent, and `@admetos/sdk/trace` skips every span step. On, the
 * recorder keeps a bounded queue (the oldest span goes first when it is full,
 * and is counted), sends batches when asked to flush (`ctx.waitUntil` on
 * Workers), and never throws into the caller.
 *
 * What a span may say is closed: only the attributes in `SPAN_ATTRIBUTES`
 * are kept, string values that look like an email, a JWT, a bearer
 * credential or a credential (`CREDENTIAL_PREFIXES` in `@admetos/contracts`)
 * are replaced, and `url.path` loses its query, its fragment and any segment
 * that looks like a credential. Never a token, an email, a name or payload
 * text.
 *
 * This module has no `node:async_hooks` import, so a runtime without
 * AsyncLocalStorage (Convex, a browser) can still open and end spans by hand
 * with `openSpan`.
 */

import { hasCredentialPrefix } from "@admetos/contracts";
import { axiomTracesConfig, flushLogs, logsFromEnv, type LogsEnv } from "./logs.js";

export type SpanKind = "internal" | "server" | "client" | "producer" | "consumer";
export type SpanStatus = "unset" | "ok" | "error";
export type AttributeValue = string | number | boolean;

/** Every attribute a span may carry. Anything else is dropped when the span ends. */
export const SPAN_ATTRIBUTES = [
  "admetos.org",
  "admetos.app",
  "admetos.event.type",
  "admetos.event.id",
  "admetos.delivery.attempt",
  /** How many spans of an outbound answer or message were scrubbed (ADR 0075): a count, never what they were. */
  "admetos.scrubbed",
  "http.request.method",
  "http.response.status_code",
  "url.path",
  "server.address",
  "error.type",
] as const;
export type SpanAttributeKey = (typeof SPAN_ATTRIBUTES)[number];
export type SpanAttributes = Partial<Record<SpanAttributeKey, AttributeValue>>;

/** A span as it is queued for export. */
export interface FinishedSpan {
  /** The service that recorded it: the exported resource's `service.name`. */
  service: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  attributes: SpanAttributes;
  status: SpanStatus;
}

export interface TracingOptions {
  /** The collector's traces URL, used as given (e.g. `https://collector.example/v1/traces`). */
  endpoint: string;
  /** Sent with every export, e.g. an API key header. Keep these in secret storage. */
  headers?: Record<string, string>;
  /** Share of new root traces recorded, 0 to 1. Default 1. A caller's sampled flag always wins. */
  sampleRate?: number;
  /** Spans held at most; when full the oldest is dropped and counted. Default 2048. */
  maxQueue?: number;
  /** Spans per export request. Default 512. */
  maxBatch?: number;
  /** Deadline of one export request. Default 5000 ms. */
  timeoutMs?: number;
  /** The exporter's fetch. Never a traced one. Default: the global fetch. */
  fetch?: typeof fetch;
}

export interface TracingStats {
  /** Spans waiting for the next flush. */
  queued: number;
  /** Spans dropped because the queue was full, since the recorder started. */
  dropped: number;
  /** Spans a collector accepted. */
  exported: number;
  /** Spans lost to export requests that failed. */
  failed: number;
  /** Explicit partial refusals and unreadable acknowledgements, present after first occurrence. */
  rejected?: number;
  unknown?: number;
}

export interface SpanRecorder {
  readonly sampleRate: number;
  /** Queue a finished span. Never throws. */
  record(span: FinishedSpan): void;
  /** Send what is queued, in batches. Never rejects. */
  flush(): Promise<void>;
  stats(): TracingStats;
}

export const DEFAULT_MAX_QUEUE = 2048;
export const DEFAULT_MAX_BATCH = 512;
export const DEFAULT_EXPORT_TIMEOUT_MS = 5000;
const MAX_STRING = 256;
const MAX_NAME = 128;
const SCOPE = { name: "@admetos/sdk", version: "0.1.0" };
const KIND_CODE: Record<SpanKind, number> = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 };
const STATUS_CODE: Record<SpanStatus, number> = { unset: 0, ok: 1, error: 2 };
const ALLOWED = new Set<string>(SPAN_ATTRIBUTES);

// ---- redaction ---------------------------------------------------------------

const EMAIL = /[^\s@/]+@[^\s@/]+\.[^\s@/]+/;
const JWT = /eyJ[\w-]{4,}\.[\w-]{4,}/;
const CREDENTIAL = /\b(bearer|basic)\s+\S/i;

/**
 * Replace a value that looks like an email, a JWT, a `Bearer`/`Basic`
 * credential or starts with a credential prefix (`CREDENTIAL_PREFIXES` in
 * `@admetos/contracts`); cap the rest at 256 characters.
 */
export function redactValue(value: string): string {
  if (EMAIL.test(value) || JWT.test(value) || CREDENTIAL.test(value) || hasCredentialPrefix(value)) return "[redacted]";
  return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
}

/**
 * A path fit to record: no query string or fragment, and any segment that
 * looks like a credential (an email, a JWT, a credential prefix, or longer
 * than 64 characters) replaced with `:redacted`.
 */
export function redactPath(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] ?? "";
  const out = bare
    .split("/")
    .map((seg) => {
      let s = seg;
      try {
        s = decodeURIComponent(seg);
      } catch {
        // keep it as sent
      }
      return s.length > 64 || EMAIL.test(s) || JWT.test(s) || hasCredentialPrefix(s) || s.includes("@") ? ":redacted" : seg;
    })
    .join("/");
  return out.length > MAX_STRING ? out.slice(0, MAX_STRING) : out;
}

/** Only allowed keys, only finite numbers, strings redacted; `url.path` through `redactPath`. */
export function sanitizeAttributes(attrs: Record<string, unknown>): SpanAttributes {
  const out: Record<string, AttributeValue> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!ALLOWED.has(key)) continue;
    if (typeof value === "string") out[key] = key === "url.path" ? redactPath(value) : redactValue(value);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
  }
  return out as SpanAttributes;
}

/** An error's kind for `error.type`: its name when it is a plain identifier, never its message. */
export function errorType(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  return /^[A-Za-z][\w.]{0,63}$/.test(name) ? name : "Error";
}

function spanName(name: string): string {
  const n = redactValue(name);
  return n.length > MAX_NAME ? n.slice(0, MAX_NAME) : n || "span";
}

// ---- sampling ---------------------------------------------------------------

/**
 * Whether a new root trace is recorded at `rate`. Decided from the trace id
 * (its last 52 bits), so every service that sees the id decides the same way.
 * The default rate is the installed recorder's, else the one `tracingFromEnv`
 * read from `OTEL_TRACES_SAMPLER_ARG` without an endpoint, else 1.
 */
export function sampleRoot(traceId: string, rate = activeRecorder()?.sampleRate ?? slot().sampleRate ?? 1): boolean {
  if (!(rate > 0)) return false;
  if (rate >= 1) return true;
  const low = parseInt(traceId.slice(-13), 16);
  if (!Number.isFinite(low)) return false;
  return low / 2 ** 52 < rate;
}

// ---- OTLP JSON ----------------------------------------------------------------

function otlpValue(v: AttributeValue): Record<string, unknown> {
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

function nanos(ms: number): string {
  return `${Math.max(0, Math.round(ms))}000000`;
}

/** The OTLP/HTTP JSON body for `spans`, one resource per service. */
export function otlpJson(spans: readonly FinishedSpan[]): { resourceSpans: unknown[] } {
  const byService = new Map<string, FinishedSpan[]>();
  for (const s of spans) {
    const list = byService.get(s.service);
    if (list) list.push(s);
    else byService.set(s.service, [s]);
  }
  return {
    resourceSpans: [...byService].map(([service, list]) => ({
      resource: {
        attributes: [
          { key: "service.name", value: { stringValue: service } },
          { key: "service.namespace", value: { stringValue: "admetos" } },
        ],
      },
      scopeSpans: [
        {
          scope: SCOPE,
          spans: list.map((s) => ({
            traceId: s.traceId,
            spanId: s.spanId,
            ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
            name: s.name,
            kind: KIND_CODE[s.kind],
            startTimeUnixNano: nanos(s.startMs),
            endTimeUnixNano: nanos(Math.max(s.endMs, s.startMs)),
            attributes: Object.entries(s.attributes).map(([key, value]) => ({ key, value: otlpValue(value as AttributeValue) })),
            status: { code: STATUS_CODE[s.status] },
          })),
        },
      ],
    })),
  };
}

// ---- the recorder -------------------------------------------------------------

function warn(msg: string, fields: Record<string, unknown>): void {
  try {
    console.warn(JSON.stringify({ time: new Date().toISOString(), level: "warn", service: "tracing", msg, ...fields }));
  } catch {
    // a log line is never worth an exception
  }
}

// Keep the collector response off the application data path. Never log its body.
async function rejectedCount(res: Response, size: number): Promise<number | undefined> {
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0, text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16384) return undefined;
      text += decoder.decode(value, { stream: true });
    }
    const reply = JSON.parse(text + decoder.decode());
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) return undefined;
    if (Object.keys(reply).some(k => k !== "partialSuccess")) return undefined;
    if (!("partialSuccess" in reply)) return 0;
    const partial = reply.partialSuccess;
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) return undefined;
    if (Object.keys(partial).some(k => k !== "rejectedSpans" && k !== "errorMessage")) return undefined;
    if ("errorMessage" in partial && typeof partial.errorMessage !== "string") return undefined;
    const n = "rejectedSpans" in partial ? partial.rejectedSpans : 0;
    if (typeof n !== "number" && !(typeof n === "string" && /^\d+$/.test(n))) return undefined;
    return Number.isSafeInteger(+n) && +n >= 0 && +n <= size ? +n : undefined;
  } catch {
    return undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

function retryDelay(header: string | null): number {
  if (header === null) return 50 + Math.floor(Math.random() * 100);
  if (/^\d+$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : Infinity;
}

/** A recorder that exports to `opts.endpoint`. Install it with `installRecorder`. */
export function spanRecorder(opts: TracingOptions): SpanRecorder {
  const maxQueue = Math.max(1, Math.floor(opts.maxQueue ?? DEFAULT_MAX_QUEUE));
  const maxBatch = Math.max(1, Math.floor(opts.maxBatch ?? DEFAULT_MAX_BATCH));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
  const rate = opts.sampleRate ?? 1;
  const sampleRate = Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 1;
  const headers = { ...(opts.headers ?? {}), "content-type": "application/json" };
  const queue: FinishedSpan[] = [];
  const counts: Omit<TracingStats, "queued"> = { dropped: 0, exported: 0, failed: 0 };
  let reportedDrops = 0;
  let flushing: Promise<void> | undefined;

  async function send(batch: FinishedSpan[]): Promise<boolean> {
    try {
      const body = JSON.stringify(otlpJson(batch));
      const signal = AbortSignal.timeout(timeoutMs);
      const deadline = Date.now() + timeoutMs;
      for (let attempt = 0; ; attempt++) {
        const res = await (opts.fetch ?? fetch)(opts.endpoint, {
          method: "POST", headers, body, redirect: "manual", signal,
        });
        if (res.status === 200) {
          const rejected = await rejectedCount(res, batch.length);
          if (rejected === undefined) {
            counts.unknown = (counts.unknown ?? 0) + batch.length;
            warn("invalid trace acknowledgement", { spans: batch.length });
            return false;
          }
          counts.exported += batch.length - rejected;
          if (rejected) {
            counts.rejected = (counts.rejected ?? 0) + rejected;
            warn("collector rejected spans", { rejected });
          }
          return true;
        }
        void res.body?.cancel().catch(() => undefined);
        if (res.ok) {
          counts.unknown = (counts.unknown ?? 0) + batch.length;
          return false;
        }
        // Only explicit retryable refusals. Never replay an ambiguous acceptance.
        if (!attempt && [429, 502, 503, 504].includes(res.status)) {
          const delay = retryDelay(res.headers.get("retry-after"));
          if (delay <= 1000 && Date.now() + delay < deadline) {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay));
            if (!signal.aborted && Date.now() < deadline) continue;
          }
        }
        counts.failed += batch.length;
        warn("span export refused", { status: res.status, spans: batch.length });
        return false;
      }
    } catch (err) {
      counts.failed += batch.length;
      warn("span export failed", { error: errorType(err), spans: batch.length });
      return false;
    }
  }

  async function drain(): Promise<void> {
    // One pass over what is queued now; a failed request leaves the rest for the next flush.
    let rounds = Math.ceil(queue.length / maxBatch);
    while (queue.length && rounds-- > 0) {
      if (!(await send(queue.splice(0, maxBatch)))) break;
    }
    if (counts.dropped > reportedDrops) {
      warn("spans dropped: the queue was full", { dropped: counts.dropped - reportedDrops, total: counts.dropped });
      reportedDrops = counts.dropped;
    }
  }

  const recorder: SpanRecorder = {
    sampleRate,
    record(span) {
      try {
        if (queue.length >= maxQueue) {
          queue.shift();
          counts.dropped++;
        }
        queue.push({ ...span, name: spanName(span.name), attributes: sanitizeAttributes(span.attributes) });
        // A full batch goes without waiting to be asked, so a process with no waitUntil still sends.
        if (queue.length >= maxBatch && !flushing) void recorder.flush();
      } catch {
        // recording is never worth an exception
      }
    },
    flush() {
      if (flushing) return flushing.then(() => (queue.length ? recorder.flush() : undefined));
      if (!queue.length) {
        if (counts.dropped > reportedDrops) void drain();
        return Promise.resolve();
      }
      flushing = drain()
        .catch(() => undefined)
        .finally(() => {
          flushing = undefined;
        });
      return flushing;
    },
    stats: () => ({ queued: queue.length, ...counts }),
  };
  return recorder;
}

// ---- the installed recorder ----------------------------------------------------

/** Shared by every copy of the SDK in one bundle, like the trace module's registration. */
const RECORDER = Symbol.for("@admetos/sdk/spans.recorder");
type Slot = { recorder?: SpanRecorder; key?: string; sampleRate?: number };
function slot(): Slot {
  const g = globalThis as Record<symbol, unknown>;
  return ((g[RECORDER] as Slot | undefined) ??= {});
}

/** Make `recorder` the one spans go to, or turn recording off with `undefined`. */
export function installRecorder(recorder: SpanRecorder | undefined): void {
  const s = slot();
  s.recorder = recorder;
  s.key = undefined;
  s.sampleRate = undefined;
}

/** The installed recorder, or undefined when tracing is off. */
export function activeRecorder(): SpanRecorder | undefined {
  return slot().recorder;
}

/**
 * Send what the installed recorder holds, and any logs the installed log sink
 * holds (`@admetos/sdk/logs`). Resolves, never rejects; nothing happens when
 * both are off.
 */
export function flushSpans(): Promise<void> {
  const r = activeRecorder();
  return Promise.all([r ? r.flush().catch(() => undefined) : undefined, flushLogs()]).then(() => undefined);
}

/** The installed recorder's counters, or undefined when tracing is off. */
export function tracingStats(): TracingStats | undefined {
  return activeRecorder()?.stats();
}

/**
 * Configuration by the standard OpenTelemetry names, as a Worker's bindings
 * or `process.env` carry them. The endpoint and headers are secrets.
 */
export interface TracingEnv extends LogsEnv {
  /** With `AXIOM_TOKEN` and no OpenTelemetry endpoint, spans go to Axiom's OTLP endpoint in this dataset. */
  AXIOM_TRACES_DATASET?: string;
  /** The collector's base URL; `/v1/traces` is appended. */
  OTEL_EXPORTER_OTLP_ENDPOINT?: string;
  /** The traces URL itself, used as given; wins over the base. */
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?: string;
  /** `name=value` pairs, comma separated, values percent-encoded (the OpenTelemetry format). */
  OTEL_EXPORTER_OTLP_HEADERS?: string;
  /** Share of new root traces sampled, 0 to 1. Default 1. Applies with or without an endpoint. */
  OTEL_TRACES_SAMPLER_ARG?: string;
}

/** `name=value,name2=value2` into headers. A malformed pair is skipped. */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (raw ?? "").split(",")) {
    const i = pair.indexOf("=");
    if (i <= 0) continue;
    const name = pair.slice(0, i).trim();
    let value = pair.slice(i + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      continue;
    }
    if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && value) out[name.toLowerCase()] = value;
  }
  return out;
}

/** The traces URL `env` names, or undefined when tracing is off or the URL is unusable (https only, except a local collector). */
export function tracesEndpoint(env: TracingEnv): string | undefined {
  const explicit = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  const raw = explicit || (base ? `${base.replace(/\/+$/, "")}/v1/traces` : "");
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.username || url.password) return undefined;
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return undefined;
  return url.toString();
}

/** `OTEL_TRACES_SAMPLER_ARG` as a rate from 0 to 1, or undefined when it is unset or not a number. */
export function samplerArg(env: TracingEnv): number | undefined {
  const raw = env.OTEL_TRACES_SAMPLER_ARG?.trim();
  if (!raw) return undefined;
  const rate = Number(raw);
  return Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : undefined;
}

/**
 * Install a recorder from `env`, once per configuration (the call is cheap to
 * repeat on every request), or turn tracing off when `env` names no endpoint.
 * Returns the installed recorder. `OTEL_TRACES_SAMPLER_ARG` decides new root
 * traces either way: a service that starts traces but exports nothing (the
 * edge router) still sets the rate for every service behind it.
 */
export function tracingFromEnv(env: TracingEnv, opts: Pick<TracingOptions, "fetch" | "maxQueue" | "maxBatch" | "timeoutMs"> = {}): SpanRecorder | undefined {
  // Logs ride the same call, so every Worker that configures tracing also ships logs when Axiom is set.
  logsFromEnv(env, opts);
  const s = slot();
  const axiom = env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ? undefined : axiomTracesConfig(env);
  const key = [env.OTEL_EXPORTER_OTLP_ENDPOINT, env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, env.OTEL_EXPORTER_OTLP_HEADERS, env.OTEL_TRACES_SAMPLER_ARG, axiom ? `axiom:${env.AXIOM_TRACES_DATASET}:${env.AXIOM_TOKEN}` : ""].join("\n");
  if (s.key === key) return s.recorder;
  const endpoint = tracesEndpoint(env) ?? axiom?.endpoint;
  if (!endpoint && key.trim() && (env.OTEL_EXPORTER_OTLP_ENDPOINT || env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT)) {
    warn("OTEL_EXPORTER_OTLP_ENDPOINT is not an https URL; tracing is off", {});
  }
  const rate = samplerArg(env);
  const headers = axiom && endpoint === axiom.endpoint ? axiom.headers : parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS);
  s.recorder = endpoint ? spanRecorder({ ...opts, endpoint, headers, sampleRate: rate ?? 1 }) : undefined;
  s.sampleRate = rate;
  s.key = key;
  return s.recorder;
}

// ---- spans by hand ---------------------------------------------------------------

/** The ids a span hangs from: `@admetos/sdk/trace`'s `Trace` has this shape. */
export interface SpanContext {
  traceId: string;
  spanId: string;
  parentId?: string;
  sampled: boolean;
}

export interface OpenSpan {
  setAttributes(attrs: SpanAttributes): void;
  setStatus(status: SpanStatus): void;
  /** Queue the span. Only the first call counts. */
  end(): void;
}

const NOOP_SPAN: OpenSpan = { setAttributes() {}, setStatus() {}, end() {} };

/**
 * A span opened and ended by hand, for runtimes without AsyncLocalStorage or
 * for work the trace module does not wrap. With tracing off, or an unsampled
 * context, it records nothing.
 */
export function openSpan(context: SpanContext, opts: { service: string; name: string; kind?: SpanKind; attributes?: SpanAttributes }): OpenSpan {
  const recorder = activeRecorder();
  if (!recorder || !context.sampled) return NOOP_SPAN;
  const startMs = Date.now();
  const attributes: Record<string, AttributeValue> = { ...(opts.attributes ?? {}) };
  let status: SpanStatus = "unset";
  let ended = false;
  return {
    setAttributes(attrs) {
      Object.assign(attributes, attrs);
    },
    setStatus(s) {
      status = s;
    },
    end() {
      if (ended) return;
      ended = true;
      recorder.record({
        service: opts.service,
        traceId: context.traceId,
        spanId: context.spanId,
        ...(context.parentId ? { parentSpanId: context.parentId } : {}),
        name: opts.name,
        kind: opts.kind ?? "internal",
        startMs,
        endMs: Date.now(),
        attributes: attributes as SpanAttributes,
        status,
      });
    },
  };
}
