import { activeTraceparent, childTrace, formatTraceparent, startTrace } from "./context.js";
import { PRIVATE_FETCH, AdmetosError, readUtf8 } from "./http.js";
import { deadline, httpCode, parseJson, retryAfter, type CallOptions } from "./transport.js";

export interface AttachmentTransport {
  /** A fresh or cached machine token bound to exactly this application, workspace and Drive. */
  token(signal: AbortSignal): string | Promise<string>;
  fetch?: typeof fetch;
  /** One operation, including every request it issues. Default 30 s. For streams also bounds an individual pending read. */
  timeoutMs?: number;
  /** Stop work on host withdrawal. Invoked before each request, including ticket requests. */
  active?(signal: AbortSignal): boolean | Promise<boolean>;
}

type Payload = string | Uint8Array<ArrayBuffer>;
export interface DriveCall {
  readonly signal: AbortSignal;
  json(
    path: string,
    method?: "GET" | "POST" | "PUT" | "DELETE",
    body?: Payload,
    ticket?: string,
    status?: number
  ): Promise<unknown>;
  bytes(signed: string, size: number): Promise<{ mediaType: string; body: ReadableStream<Uint8Array> }>;
}

function discard(r: Response) {
  void r.body?.cancel().catch(() => {});
}

// Do not buffer a whole download. Abandon a short or oversized body even if its
// declared length was correct. Already-consumed chunks cannot be recalled.
function exactStream(r: Response, size: number, ms: number, signal?: AbortSignal): ReadableStream<Uint8Array> {
  if (
    !r.body ||
    r.bodyUsed ||
    r.body.locked ||
    r.headers.has("content-range") ||
    r.headers.get("content-length") !== String(size)
  ) {
    discard(r);
    throw new AdmetosError("invalid_response", true);
  }
  const reader = r.body.getReader();
  let received = 0;
  let closed = false;
  let abort: () => void;
  function close(cancel: boolean) {
    closed = true;
    signal?.removeEventListener("abort", abort);
    if (cancel) void reader.cancel().catch(() => {});
    else reader.releaseLock();
  }
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        abort = () => {
          if (closed) return;
          close(true);
          controller.error(new AdmetosError("aborted", true));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      },
      async pull(controller) {
        try {
          const next = await deadline(ms, signal, async (limit) => {
            // A zero-byte object can arrive as an empty chunk followed by EOF.
            // Keep the same deadline while skipping empty chunks. Bound even an
            // immediately resolving producer that never gives the timer a turn.
            for (let i = 0; i <= 64; i++) {
              limit.throwIfAborted();
              const item = await reader.read();
              if (item.done || !(item.value instanceof Uint8Array) || item.value.byteLength) return item;
            }
            throw new AdmetosError("invalid_response", true);
          });
          if (closed) return;
          if (next.done) {
            if (received !== size) throw new AdmetosError("invalid_response", true);
            close(false);
            controller.close();
            return;
          }
          if (!(next.value instanceof Uint8Array) || !next.value.byteLength || (received += next.value.byteLength) > size)
            throw new AdmetosError("invalid_response", true);
          controller.enqueue(next.value);
        } catch (e) {
          if (closed) return;
          close(true);
          controller.error(new AdmetosError(e instanceof AdmetosError ? e.code : "unavailable", true));
        }
      },
      cancel() {
        if (!closed) close(true);
      },
    },
    { highWaterMark: 0 }
  );
}

/** JSON, binary parts and version-specific content have distinct credential rules. No automatic retry. */
export function attachmentTransport(base: string, options: AttachmentTransport) {
  const { token, active, timeoutMs, fetch: send = globalThis.fetch } = options;
  if (typeof token !== "function" || typeof send !== "function" || (active !== undefined && typeof active !== "function")) {
    throw new AdmetosError("invalid_argument");
  }
  return async function run<T>(opts: CallOptions | undefined, work: (service: DriveCall) => Promise<T>): Promise<T> {
    const trace = startTrace(opts?.traceparent ?? activeTraceparent());
    const ms = opts?.timeoutMs ?? timeoutMs ?? 30_000;
    const outer = opts?.signal;
    let sent = false;
    try {
      return await deadline(ms, outer, async (signal) => {
        const check = async () => {
          signal.throwIfAborted();
          if (active && (await active(signal)) !== true) throw new AdmetosError("forbidden");
          signal.throwIfAborted();
        };
        async function request(
          url: string,
          method: string,
          body: Payload | undefined,
          credential: string | null | undefined,
          expected: number
        ) {
          await check();
          const headers: Record<string, string> = { traceparent: formatTraceparent(childTrace(trace)) };
          if (credential !== null) {
            const bearer = credential ?? (await token(signal));
            if (!bearer || typeof bearer !== "string" || /[^\x21-\x7e]/.test(bearer)) throw new AdmetosError("unauthenticated");
            headers.authorization = "Bearer " + bearer;
            headers.accept = "application/json";
            if (credential === undefined) await check();
          }
          if (body !== undefined)
            headers["content-type"] = typeof body === "string" ? "application/json" : "application/octet-stream";
          signal.throwIfAborted();
          sent = true;
          const r = await send(url, { method, body, headers, signal, ...PRIVATE_FETCH });
          if (signal.aborted || r.status !== expected) {
            discard(r);
            signal.throwIfAborted();
            const code = r.ok ? "invalid_response" : r.status === 451 ? "forbidden" : httpCode(r.status);
            throw new AdmetosError(code, true, r.status, retryAfter(r.headers.get("retry-after")));
          }
          return r;
        }
        const result = await work({
          signal,
          async json(path, method = "GET", body, ticket, expected = 200) {
            const r = await request(base + path, method, body, ticket, expected);
            if (expected === 204) {
              discard(r);
              return;
            }
            let value: unknown;
            try {
              value = parseJson(await readUtf8(r, 256 * 1024, signal));
            } catch (e) {
              throw new AdmetosError(e instanceof AdmetosError ? e.code : "invalid_response", true, r.status);
            }
            await check();
            return value;
          },
          async bytes(signed, size) {
            const r = await request(signed, "GET", undefined, null, 200);
            try {
              await check();
            } catch (e) {
              discard(r);
              throw e;
            }
            return {
              mediaType: r.headers.get("content-type") ?? "application/octet-stream",
              body: exactStream(r, size, ms, outer),
            };
          },
        });
        signal.throwIfAborted();
        return result;
      });
    } catch (e) {
      // Never carry a URL, credential, upstream message or raw host exception into diagnostics.
      if (e instanceof AdmetosError) throw new AdmetosError(e.code, sent, e.status, e.retryAfterMs, trace.traceId);
      throw new AdmetosError("unavailable", sent, undefined, undefined, trace.traceId);
    }
  };
}
