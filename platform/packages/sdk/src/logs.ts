/**
 * Logs shipped somewhere searchable, behind a port (goal: Axiom for logs and
 * traces). `createLogger` in `@admetos/sdk/trace` always writes its JSON line
 * to the console; with a sink installed it also hands the same record here.
 *
 * Adapters: Axiom (its ingest API, one `fetch`, no SDK), memory (tests) and
 * console (a sink that only prints, for a process with no drain). Off unless
 * configured: with no sink installed nothing is queued or sent.
 *
 * What a record may say is the logger's rule: never a secret, a token or a
 * body. The sink enforces what it can on top: string values that look like
 * an email, a JWT, a bearer credential or an Admetos credential prefix are
 * replaced, long strings are capped, and nested objects are flattened to
 * JSON strings of at most 1 KB.
 *
 * This module imports nothing from `node:`, so it runs on Workers, in
 * Convex and in a browser.
 */

import { containsMcpAccessKey, hasCredentialPrefix } from "@admetos/contracts";

export type LogLevel = "debug" | "info" | "warn" | "error";

/** One log record as shipped. `_time` is what Axiom indexes on. */
export interface LogRecord {
  _time: string;
  level: LogLevel;
  service: string;
  msg: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  [field: string]: unknown;
}

export interface LogSink {
  write(record: LogRecord): void;
  /** Send what is queued. Resolves, never rejects. */
  flush(): Promise<void>;
  stats(): { queued: number; sent: number; failed: number; dropped: number };
}

const EMAIL = /[^\s@/]+@[^\s@/]+\.[^\s@/]+/;
const JWT = /eyJ[\w-]{4,}\.[\w-]{4,}/;
const CREDENTIAL = /\b(bearer|basic)\s+\S/i;
const MAX_STRING = 2048;
const MAX_NESTED = 1024;
/** Keys whose values are never shipped, whatever they hold. */
const SECRET_KEY = /(^|_|-)(token|secret|password|authorization|cookie|apikey|api_key|otp)$/i;

function cleanString(value: string): string {
  if (EMAIL.test(value) || JWT.test(value) || CREDENTIAL.test(value) || hasCredentialPrefix(value) || containsMcpAccessKey(value)) return "[redacted]";
  return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
}

/** A record fit to leave the process. */
export function sanitizeRecord(record: LogRecord): LogRecord {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (containsMcpAccessKey(key)) continue;
    if (key !== "msg" && SECRET_KEY.test(key)) {
      out[key] = "[redacted]";
      continue;
    }
    if (typeof value === "string") out[key] = cleanString(value);
    else if (typeof value === "number") out[key] = Number.isFinite(value) ? value : String(value);
    else if (typeof value === "boolean" || value === null) out[key] = value;
    else if (value === undefined) continue;
    else {
      let s: string;
      try {
        s = JSON.stringify(value) ?? "";
      } catch {
        s = "[unserializable]";
      }
      // Inspect before truncating so a key crossing the cut cannot leak a fragment.
      out[key] = containsMcpAccessKey(s) ? "[redacted]" : cleanString(s.length > MAX_NESTED ? s.slice(0, MAX_NESTED) : s);
    }
  }
  return out as LogRecord;
}

/** Turn a console line from `logLine` back into a record. */
export function recordFromLine(line: string): LogRecord | undefined {
  try {
    const o = JSON.parse(line) as Record<string, unknown>;
    if (typeof o.msg !== "string" || typeof o.service !== "string") return undefined;
    const { time, ...rest } = o;
    return { ...(rest as Omit<LogRecord, "_time">), _time: typeof time === "string" ? time : new Date().toISOString() } as LogRecord;
  } catch {
    return undefined;
  }
}

export interface AxiomOptions {
  /** The dataset to ingest into. */
  dataset: string;
  /** An Axiom API token with ingest rights on the dataset. Keep it in secret storage. */
  token: string;
  /** Default `https://api.axiom.co`. An edge ingest URL (`https://<region>.aws.edge.axiom.co`) also works. */
  url?: string;
  fetch?: typeof fetch;
  /** Records held at most; when full the oldest goes and is counted. Default 1000. */
  maxQueue?: number;
  /** Records per request. Default 500. */
  maxBatch?: number;
  timeoutMs?: number;
  /** Lowest level shipped. Default `info`. */
  minLevel?: LogLevel;
}

const LEVELS: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** The ingest URL for a dataset: the classic API path, or an edge host's path. */
export function axiomIngestUrl(url: string, dataset: string): string {
  const base = url.replace(/\/+$/, "");
  const d = encodeURIComponent(dataset);
  return /\.edge\.axiom\.co$/.test(new URL(base).hostname) ? `${base}/v1/ingest/${d}` : `${base}/v1/datasets/${d}/ingest`;
}

/** Ship records to Axiom's ingest API in batches. */
export function axiomSink(opts: AxiomOptions): LogSink {
  const url = axiomIngestUrl(opts.url ?? "https://api.axiom.co", opts.dataset);
  const maxQueue = Math.max(1, opts.maxQueue ?? 1000);
  const maxBatch = Math.max(1, opts.maxBatch ?? 500);
  const min = LEVELS[opts.minLevel ?? "info"];
  const queue: LogRecord[] = [];
  const counts = { sent: 0, failed: 0, dropped: 0 };
  let flushing: Promise<void> | undefined;

  async function send(batch: LogRecord[]): Promise<boolean> {
    try {
      const res = await (opts.fetch ?? fetch)(url, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json" },
        body: JSON.stringify(batch),
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 5000),
      });
      await res.body?.cancel().catch(() => undefined);
      if (res.ok) {
        counts.sent += batch.length;
        return true;
      }
      counts.failed += batch.length;
      return false;
    } catch {
      counts.failed += batch.length;
      return false;
    }
  }

  const sink: LogSink = {
    write(record) {
      try {
        if (LEVELS[record.level] < min) return;
        if (queue.length >= maxQueue) {
          queue.shift();
          counts.dropped++;
        }
        queue.push(sanitizeRecord(record));
        if (queue.length >= maxBatch && !flushing) void sink.flush();
      } catch {
        // shipping a log is never worth an exception
      }
    },
    flush() {
      if (flushing) return flushing.then(() => (queue.length ? sink.flush() : undefined));
      if (!queue.length) return Promise.resolve();
      flushing = (async () => {
        let rounds = Math.ceil(queue.length / maxBatch);
        while (queue.length && rounds-- > 0) {
          const batch = queue.splice(0, maxBatch);
          if (!(await send(batch))) {
            // Put the batch back for the next flush, within the queue's bound.
            queue.unshift(...batch.slice(-(maxQueue - queue.length)));
            break;
          }
        }
      })()
        .catch(() => undefined)
        .finally(() => {
          flushing = undefined;
        });
      return flushing;
    },
    stats: () => ({ queued: queue.length, ...counts }),
  };
  return sink;
}

/** Keeps records in memory, sanitized as Axiom would get them. For tests and local runs. */
export function memorySink(): LogSink & { records: LogRecord[] } {
  const records: LogRecord[] = [];
  return {
    records,
    write: (r) => void records.push(sanitizeRecord(r)),
    flush: () => Promise.resolve(),
    stats: () => ({ queued: 0, sent: records.length, failed: 0, dropped: 0 }),
  };
}

/** Prints each record as one JSON line. For a process whose console is not already drained. */
export function consoleSink(print: (line: string) => void = (l) => console.log(l)): LogSink {
  let sent = 0;
  return {
    write(r) {
      try {
        print(JSON.stringify(sanitizeRecord(r)));
        sent++;
      } catch {
        // never throw from a log
      }
    },
    flush: () => Promise.resolve(),
    stats: () => ({ queued: 0, sent, failed: 0, dropped: 0 }),
  };
}

// ---- the installed sink ---------------------------------------------------------

const SINK = Symbol.for("@admetos/sdk/logs.sink");
type Slot = { sink?: LogSink; key?: (env: LogsEnv) => boolean };
function slot(): Slot {
  const g = globalThis as Record<symbol, unknown>;
  return ((g[SINK] as Slot | undefined) ??= {});
}

/** Make `sink` the one logs go to, or stop shipping with `undefined`. */
export function installLogSink(sink: LogSink | undefined): void {
  const s = slot();
  s.sink = sink;
  s.key = undefined;
}

export function activeLogSink(): LogSink | undefined {
  return slot().sink;
}

/** Send what the installed sink holds. Resolves, never rejects. */
export function flushLogs(): Promise<void> {
  const s = activeLogSink();
  return s ? s.flush().catch(() => undefined) : Promise.resolve();
}

/** Configuration as a Worker's bindings or `process.env` carry it. The token is a secret. */
export interface LogsEnv {
  AXIOM_TOKEN?: string;
  /** Dataset for logs. */
  AXIOM_DATASET?: string;
  /** Optional ingest base URL (an edge region). */
  AXIOM_URL?: string;
  /** Optional lowest level shipped: debug, info (default), warn, error. */
  AXIOM_LOG_LEVEL?: string;
}

/**
 * Install an Axiom sink from `env`, once per configuration (cheap to call on
 * every request), or turn shipping off when the token or dataset is unset.
 */
export function logsFromEnv(env: LogsEnv, opts: Pick<AxiomOptions, "fetch" | "maxQueue" | "maxBatch" | "timeoutMs"> = {}): LogSink | undefined {
  const s = slot();
  // Older copies sharing this symbol may still store a string key.
  if (typeof s.key === "function" && s.key(env)) return s.sink;
  const token = env.AXIOM_TOKEN?.trim();
  const dataset = env.AXIOM_DATASET?.trim();
  let url = env.AXIOM_URL?.trim() || undefined;
  if (url) {
    try {
      if (new URL(url).protocol !== "https:") url = undefined;
    } catch {
      url = undefined;
    }
  }
  const level = env.AXIOM_LOG_LEVEL?.trim() as LogLevel | undefined;
  s.sink = token && dataset ? axiomSink({ ...opts, token, dataset, ...(url ? { url } : {}), ...(level && level in LEVELS ? { minLevel: level } : {}) }) : undefined;
  s.key = logInputs(env);
  return s.sink;
}

// Compare the chosen scalar settings without copying secrets into a
// delimited string on each request or retaining the entire environment.
function logInputs({ AXIOM_TOKEN, AXIOM_DATASET, AXIOM_URL, AXIOM_LOG_LEVEL }: LogsEnv) {
  return (env: LogsEnv) => env.AXIOM_TOKEN === AXIOM_TOKEN && env.AXIOM_DATASET === AXIOM_DATASET &&
    env.AXIOM_URL === AXIOM_URL && env.AXIOM_LOG_LEVEL === AXIOM_LOG_LEVEL;
}

/**
 * OTLP settings that send `@admetos/sdk/spans` to Axiom: traces go to
 * `<url>/v1/traces` with the token and the traces dataset as headers.
 * `tracingFromEnv` uses this when `AXIOM_TOKEN` and `AXIOM_TRACES_DATASET`
 * are set and no OpenTelemetry endpoint is.
 */
export function axiomTracesConfig(env: { AXIOM_TOKEN?: string; AXIOM_TRACES_DATASET?: string }): { endpoint: string; headers: Record<string, string> } | undefined {
  const token = env.AXIOM_TOKEN?.trim();
  const dataset = env.AXIOM_TRACES_DATASET?.trim();
  if (!token || !dataset) return undefined;
  return { endpoint: "https://api.axiom.co/v1/traces", headers: { authorization: `Bearer ${token}`, "x-axiom-dataset": dataset } };
}
