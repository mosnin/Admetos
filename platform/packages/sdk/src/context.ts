// W3C trace context without a Node dependency. Shared by the server and portable clients.
import { sampleRoot } from "./spans.js";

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

/** The current request when a host installed @admetos/sdk/trace. */
export function activeTraceparent(): string | undefined {
  const read = (globalThis as Record<symbol, unknown>)[Symbol.for("@admetos/sdk/trace.currentTraceparent")];
  return typeof read === "function" ? (read as () => string | undefined)() : undefined;
}
