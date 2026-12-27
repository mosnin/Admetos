/**
 * Structured logs with a W3C trace id, for Workers and Node. One JSON object
 * per line on the console, which every log drain reads; no vendor SDK.
 *
 * A request carries a trace in: `traceparent` (W3C Trace Context), or a new
 * one when it has none. Everything logged while handling it names the trace,
 * and every outbound call made through `tracedFetch` carries it on, as a child
 * span, so one action across Accounts, the bus, the gateway and billing reads
 * as one trace.
 *
 * The current trace lives in an AsyncLocalStorage (Workers: the
 * `nodejs_compat` or `nodejs_als` flag), so code deep in a request needs no
 * extra parameter to log with it or call out with it.
 *
 * With a span recorder installed (`@admetos/sdk/spans`, ADR 0029), the same
 * wrappers record spans: `withTrace` a server span, `tracedFetch` a client
 * span under it, and `inTrace` given a name a span of its own. With none
 * installed they record nothing and send nothing.
 */

// @ts-ignore: node:async_hooks is typed only where @types/node is present; the shape used is declared below.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";

interface Storage<T> {
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
}
const AsyncLocalStorage = NodeAsyncLocalStorage as new <T>() => Storage<T>;

import {
  activeRecorder,
  errorType,
  flushSpans,
  sampleRoot,
  type AttributeValue,
  type SpanAttributes,
  type SpanKind,
  type SpanStatus,
} from "./spans.js";
import { containsMcpAccessKey, scrubMcpAccessKeys } from "@admetos/contracts";
import { activeLogSink, recordFromLine } from "./logs.js";

export interface Trace {
  /** 32 lowercase hex digits, never all zero. */
  traceId: string;
  /** This service's span: 16 lowercase hex digits, never all zero. */
  spanId: string;
  /** The caller's span, when the request carried one. */
  parentId?: string;
  /** The sampled flag, carried on as received. */
  sampled: boolean;
}

const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

function hex(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  let s = "";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s;
}

function nonZero(bytes: number): string {
  for (;;) {
    const id = hex(bytes);
    if (/[^0]/.test(id)) return id;
  }
}

/** A `traceparent` header, or undefined when it is missing or malformed (version ff and all-zero ids are invalid). */
export function parseTraceparent(value: string | null | undefined): { traceId: string; parentId: string; sampled: boolean } | undefined {
  const m = TRACEPARENT.exec((value ?? "").trim().toLowerCase());
  if (!m || m[1] === "ff" || /^0+$/.test(m[2]!) || /^0+$/.test(m[3]!)) return undefined;
  return { traceId: m[2]!, parentId: m[3]!, sampled: (parseInt(m[4]!, 16) & 1) === 1 };
}

/**
 * Continue the caller's trace with a new span, or start one. A continued
 * trace keeps the caller's sampled flag; a new one is sampled at the
 * installed recorder's rate (every one when tracing is off, as before).
 */
export function startTrace(traceparent?: string | null): Trace {
  const parent = parseTraceparent(traceparent);
  if (parent) return { traceId: parent.traceId, spanId: nonZero(8), parentId: parent.parentId, sampled: parent.sampled };
  const traceId = nonZero(16);
  return { traceId, spanId: nonZero(8), sampled: sampleRoot(traceId) };
}

/** A child span of `trace`, for an outbound call. */
export function childTrace(trace: Trace): Trace {
  return { traceId: trace.traceId, spanId: nonZero(8), parentId: trace.spanId, sampled: trace.sampled };
}

export function formatTraceparent(trace: Trace): string {
  return `00-${trace.traceId}-${trace.spanId}-${trace.sampled ? "01" : "00"}`;
}

/** The span being recorded for the current trace, when one is. */
interface Recording {
  attributes: Record<string, AttributeValue>;
  status: SpanStatus;
}

const storage = new AsyncLocalStorage<{ trace: Trace; service: string; span?: Recording; logFields?: Fields; projected?: boolean }>();

/** Run `fn` with `trace` as the current trace. */
export function runWithTrace<R>(service: string, trace: Trace, fn: () => R): R {
  return storage.run({ trace, service }, fn);
}

/** The trace of the work in progress, if any. */
export function currentTrace(): Trace | undefined {
  return storage.getStore()?.trace;
}

/**
 * Lets `createEvent` (`@admetos/sdk/events`) read the current trace without
 * importing this module: the events entry point stays free of
 * `node:async_hooks`, so it still loads where there is no AsyncLocalStorage.
 * Registered once, when this module is first loaded, which is before any
 * trace can be current. Keyed by `Symbol.for`, so two copies of the SDK in
 * one bundle share it.
 */
export const CURRENT_TRACEPARENT = Symbol.for("@admetos/sdk/trace.currentTraceparent");
(globalThis as Record<symbol, unknown>)[CURRENT_TRACEPARENT] ??= (): string | undefined => {
  const trace = currentTrace();
  return trace ? formatTraceparent(trace) : undefined;
};

/** The `traceparent` to send on an outbound call: a child span of the current trace. Undefined outside one. */
export function outboundTraceparent(): string | undefined {
  const trace = currentTrace();
  return trace ? formatTraceparent(childTrace(trace)) : undefined;
}

/**
 * Add attributes to the span being recorded (`SPAN_ATTRIBUTES` only; the rest
 * are dropped when it ends). Does nothing outside a recorded span.
 */
export function setSpanAttributes(attrs: SpanAttributes): void {
  const span = storage.getStore()?.span;
  if (span) Object.assign(span.attributes, attrs);
}

/**
 * Add fields to the one line `withTrace` logs for the request in progress
 * (e.g. which upstream answered). The same rule as every log field: never a
 * secret, a token, a code or an email. Does nothing outside `withTrace`.
 */
export function setLogFields(fields: Fields): void {
  const extra = storage.getStore()?.logFields;
  if (extra) Object.assign(extra, fields);
}

/** Mark the span being recorded as failed or fine. Does nothing outside a recorded span. */
export function setSpanStatus(status: SpanStatus): void {
  const span = storage.getStore()?.span;
  if (span) span.status = status;
}

function record(service: string, trace: Trace, name: string, kind: SpanKind, span: Recording, startMs: number): void {
  activeRecorder()?.record({
    service,
    traceId: trace.traceId,
    spanId: trace.spanId,
    ...(trace.parentId ? { parentSpanId: trace.parentId } : {}),
    name,
    kind,
    startMs,
    endMs: Date.now(),
    attributes: span.attributes as SpanAttributes,
    status: span.status,
  });
}

const standardMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
function methodOf(method: string | undefined, projected = false): string {
  const m = (method ?? "GET").toUpperCase();
  if (projected) return standardMethods.has(m) ? m : "HTTP";
  return /^[A-Z]{1,16}$/.test(m) ? m : "HTTP";
}

/**
 * `fetch` that carries the current trace on (`traceparent`), unless the call
 * already sets one. Inside a recorded span it records a client span: method,
 * the server's host, status. Never the path or query of someone else's URL,
 * which can hold a webhook's secret.
 */
export function tracedFetch(f: typeof fetch): typeof fetch {
  return async (input, init) => {
    const store = storage.getStore();
    if (!store) return f(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const own = parseTraceparent(headers.get("traceparent"));
    let child: Trace | undefined;
    if (own) {
      // The call chose its own span: record that one, when it belongs to this trace.
      if (own.traceId === store.trace.traceId) child = { traceId: own.traceId, spanId: own.parentId, parentId: store.trace.spanId, sampled: own.sampled };
    } else {
      child = childTrace(store.trace);
      headers.set("traceparent", formatTraceparent(child));
    }
    if (!child || !store.span || !child.sampled || !activeRecorder()) return f(input, { ...init, headers });
    const span: Recording = { attributes: {}, status: "unset" };
    const method = methodOf(init?.method ?? (input instanceof Request ? input.method : undefined), store.projected);
    span.attributes["http.request.method"] = method;
    try {
      if (!store.projected) span.attributes["server.address"] = new URL(input instanceof Request ? input.url : String(input)).hostname;
    } catch {
      // a relative URL names no server
    }
    const started = Date.now();
    try {
      const res = await f(input, { ...init, headers });
      span.attributes["http.response.status_code"] = res.status;
      if (res.status >= 400) span.status = "error";
      return res;
    } catch (err) {
      span.status = "error";
      span.attributes["error.type"] = store.projected ? "Error" : errorType(err);
      throw err;
    } finally {
      record(store.service, child, method, "client", span, started);
    }
  };
}

export type Level = "debug" | "info" | "warn" | "error";

/** Fields of a log line. Never put a secret, a token, a code or an email body here. */
export type Fields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: Fields): void;
  info(msg: string, fields?: Fields): void;
  warn(msg: string, fields?: Fields): void;
  error(msg: string, fields?: Fields): void;
}

/** An error as fields: its name and message, never a stack with request data in it. */
export function errorFields(err: unknown): Fields {
  if (err instanceof Error) return { error: err.message, errorName: err.name };
  return { error: String(err) };
}

/** One JSON line: time, level, service, message, the current trace, then `fields`. */
export function logLine(level: Level, service: string, msg: string, fields: Fields = {}): string {
  const store = storage.getStore();
  const trace = store?.trace;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    service: store?.service ?? service,
    msg,
    ...(trace ? { traceId: trace.traceId, spanId: trace.spanId, ...(trace.parentId ? { parentSpanId: trace.parentId } : {}) } : {}),
    ...fields,
  });
  // Applies before console output and any configured log drain, including
  // nested fields, object names and arbitrary error text.
  if (!containsMcpAccessKey(line)) return line;
  try {
    // Parse only the original serialization. Never evaluate getters or
    // toJSON twice. Drop fields with credential names instead of merging
    // multiple such keys into one redacted property.
    return JSON.stringify(JSON.parse(line, (key, value: unknown) =>
      containsMcpAccessKey(key) ? undefined : typeof value === "string" ? scrubMcpAccessKeys(value).value : value));
  } catch {
    return JSON.stringify({ time: new Date().toISOString(), level, service: "[redacted]", msg: "[redacted]" });
  }
}

/** A logger for one service. Lines go to `console[level]`, so Workers tags them with their level. */
export function createLogger(service: string): Logger {
  const emit = (level: Level) => (msg: string, fields?: Fields) => {
    const line = logLine(level, service, msg, fields);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else if (level === "debug") console.debug(line);
    else console.log(line);
    // With a sink installed (`@admetos/sdk/logs`, e.g. Axiom), the same record is shipped too.
    const sink = activeLogSink();
    if (sink) {
      const record = recordFromLine(line);
      if (record) sink.write(record);
    }
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error") };
}

/**
 * Wrap a fetch handler: continue or start the trace, run the handler inside
 * it, answer with `traceparent` (this service's span) and log one line per
 * request (method, path, status, duration, and whatever the handler added
 * with `setLogFields`). The query string is not logged: it can carry codes
 * and tokens.
 */
export function withTrace<A extends unknown[]>(
  service: string,
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
  options?: {
    /** Fixed label for routes whose paths contain private parameters. */
    pathLabel: string;
    /** Opt in to a positive projection of the server span and request
     * log, even when spans are not sampled. Also suppress raw errors,
     * nonstandard method names and outbound host labels. A projection
     * failure drops the extra fields. Domain audit stores stay separate. */
    project?: (extra: Readonly<Fields>) => Record<string, AttributeValue>;
  },
): (request: Request, ...rest: A) => Promise<Response> {
  const log = createLogger(service);
  return (request, ...rest) => {
    const trace = startTrace(request.headers.get("traceparent"));
    const recording = trace.sampled && activeRecorder() !== undefined;
    const project = options?.project;
    const projected = !!project;
    const span: Recording | undefined = recording || projected ? { attributes: {}, status: "unset" } : undefined;
    const logFields: Fields = {};
    return storage.run({ trace, service, logFields, projected, ...(span ? { span } : {}) }, async () => {
      const started = Date.now();
      const path = options?.pathLabel ?? new URL(request.url).pathname;
      const method = methodOf(request.method, projected);
      const loggedMethod = projected ? method : request.method;
      const summary = (): Fields => {
        if (!project || !span) return logFields;
        try {
          span.attributes = { ...project({ ...span.attributes, ...logFields }) };
        } catch {
          span.attributes = {};
        }
        return span.attributes;
      };
      const end = (status: number | undefined, err?: unknown) => {
        if (!span || !recording) return;
        span.attributes["http.request.method"] = method;
        span.attributes["url.path"] = path;
        if (status !== undefined) span.attributes["http.response.status_code"] = status;
        if (err !== undefined) span.attributes["error.type"] = projected ? "Error" : errorType(err);
        if (err !== undefined || (status ?? 0) >= 500) span.status = "error";
        // An asynchronous continuation may still hold the unsealed recording.
        // Detach the projected snapshot before handing it to a sink.
        record(service, trace, method, "server", projected ? { ...span, attributes: { ...span.attributes } } : span, started);
        // On Workers the context is among the handler's arguments: send the spans after the response.
        const ctx = rest.find((a): a is { waitUntil(p: Promise<unknown>): void } => typeof (a as { waitUntil?: unknown } | null)?.waitUntil === "function");
        if (ctx) {
          try {
            ctx.waitUntil(flushSpans());
          } catch {
            // a context that will not wait loses the spans, never the response
          }
        }
      };
      let res: Response;
      try {
        res = await handler(request, ...rest);
      } catch (err) {
        log.error("request failed", { ...summary(), method: loggedMethod, path, ms: Date.now() - started,
          ...(projected ? {} : errorFields(err)) });
        end(undefined, err);
        throw err;
      }
      log.info("request", { ...summary(), method: loggedMethod, path, status: res.status, ms: Date.now() - started });
      end(res.status);
      // A protocol upgrade (101) hands over a socket: its response cannot be copied, and its headers are already the peer's.
      if (res.status === 101) return res;
      try {
        res.headers.set("traceparent", formatTraceparent(trace));
        return res;
      } catch {
        // Immutable headers (a fetched response passed through): copy once.
        const copy = new Response(res.body, res);
        copy.headers.set("traceparent", formatTraceparent(trace));
        return copy;
      }
    });
  };
}

/** What `inTrace` records about the work, when a recorder is installed. */
export interface SpanOptions {
  /** A fixed name for the kind of work, e.g. `events.deliver`. Never ids or payload. */
  name: string;
  kind?: SpanKind;
  attributes?: SpanAttributes;
}

/**
 * Run background work (a cron, a queue batch) in a trace of its own, or the
 * one it carries on. Given `span`, the work is recorded as a span (and calls
 * made through `tracedFetch` inside it as its children); without, nothing is
 * recorded for it.
 */
export function inTrace<R>(service: string, fn: () => R, traceparent?: string | null, span?: SpanOptions): R {
  const trace = startTrace(traceparent);
  if (!span || !trace.sampled || !activeRecorder()) return runWithTrace(service, trace, fn);
  const rec: Recording = { attributes: { ...(span.attributes ?? {}) }, status: "unset" };
  const started = Date.now();
  const fail = (err: unknown) => {
    rec.status = "error";
    rec.attributes["error.type"] = errorType(err);
  };
  const done = () => record(service, trace, span.name, span.kind ?? "internal", rec, started);
  return storage.run({ trace, service, span: rec }, () => {
    let out: R;
    try {
      out = fn();
    } catch (err) {
      fail(err);
      done();
      throw err;
    }
    if (out instanceof Promise) {
      return out.then(
        (v) => {
          done();
          return v;
        },
        (err: unknown) => {
          fail(err);
          done();
          throw err;
        },
      ) as R;
    }
    done();
    return out;
  });
}
