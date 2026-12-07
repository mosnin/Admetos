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
 */

// @ts-ignore: node:async_hooks is typed only where @types/node is present; the shape used is declared below.
import { AsyncLocalStorage as NodeAsyncLocalStorage } from "node:async_hooks";

interface Storage<T> {
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
}
const AsyncLocalStorage = NodeAsyncLocalStorage as new <T>() => Storage<T>;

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

/** Continue the caller's trace with a new span, or start one. */
export function startTrace(traceparent?: string | null): Trace {
  const parent = parseTraceparent(traceparent);
  if (parent) return { traceId: parent.traceId, spanId: nonZero(8), parentId: parent.parentId, sampled: parent.sampled };
  return { traceId: nonZero(16), spanId: nonZero(8), sampled: true };
}

/** A child span of `trace`, for an outbound call. */
export function childTrace(trace: Trace): Trace {
  return { traceId: trace.traceId, spanId: nonZero(8), parentId: trace.spanId, sampled: trace.sampled };
}

export function formatTraceparent(trace: Trace): string {
  return `00-${trace.traceId}-${trace.spanId}-${trace.sampled ? "01" : "00"}`;
}

const storage = new AsyncLocalStorage<{ trace: Trace; service: string }>();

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

/** `fetch` that carries the current trace on (`traceparent`), unless the call already sets one. */
export function tracedFetch(f: typeof fetch): typeof fetch {
  return (input, init) => {
    const tp = outboundTraceparent();
    if (!tp) return f(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has("traceparent")) headers.set("traceparent", tp);
    return f(input, { ...init, headers });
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
  return JSON.stringify({
    time: new Date().toISOString(),
    level,
    service: store?.service ?? service,
    msg,
    ...(trace ? { traceId: trace.traceId, spanId: trace.spanId, ...(trace.parentId ? { parentSpanId: trace.parentId } : {}) } : {}),
    ...fields,
  });
}

/** A logger for one service. Lines go to `console[level]`, so Workers tags them with their level. */
export function createLogger(service: string): Logger {
  const emit = (level: Level) => (msg: string, fields?: Fields) => {
    const line = logLine(level, service, msg, fields);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else if (level === "debug") console.debug(line);
    else console.log(line);
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error") };
}

/**
 * Wrap a fetch handler: continue or start the trace, run the handler inside
 * it, answer with `traceparent` (this service's span) and log one line per
 * request (method, path, status, duration). The query string is not logged:
 * it can carry codes and tokens.
 */
export function withTrace<A extends unknown[]>(
  service: string,
  handler: (request: Request, ...rest: A) => Response | Promise<Response>,
): (request: Request, ...rest: A) => Promise<Response> {
  const log = createLogger(service);
  return (request, ...rest) => {
    const trace = startTrace(request.headers.get("traceparent"));
    return runWithTrace(service, trace, async () => {
      const started = Date.now();
      const path = new URL(request.url).pathname;
      let res: Response;
      try {
        res = await handler(request, ...rest);
      } catch (err) {
        log.error("request failed", { method: request.method, path, ms: Date.now() - started, ...errorFields(err) });
        throw err;
      }
      log.info("request", { method: request.method, path, status: res.status, ms: Date.now() - started });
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

/** Run background work (a cron, a queue batch) in a trace of its own, or the one it carries on. */
export function inTrace<R>(service: string, fn: () => R, traceparent?: string | null): R {
  return runWithTrace(service, startTrace(traceparent), fn);
}
