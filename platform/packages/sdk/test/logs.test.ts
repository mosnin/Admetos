import { afterEach, describe, expect, it } from "vitest";
import { activeLogSink, axiomIngestUrl, axiomSink, consoleSink, flushLogs, installLogSink, logsFromEnv, memorySink, sanitizeRecord, type LogRecord } from "../src/logs.js";
import { createLogger, inTrace, logLine } from "../src/trace.js";
import { activeRecorder, installRecorder, tracingFromEnv } from "../src/spans.js";

const rec = (over: Partial<LogRecord> = {}): LogRecord => ({ _time: "2026-12-11T00:00:00.000Z", level: "info", service: "test", msg: "hello", ...over });

function fakeFetch(status = 200) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const f = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return new Response(null, { status });
  }) as typeof fetch;
  return { f, calls };
}

afterEach(() => {
  installLogSink(undefined);
  installRecorder(undefined);
});

describe("sanitizeRecord", () => {
  it("removes embedded MCP keys before the console and sink, including keys crossing a length cap", () => {
    const secret = "amk_" + "Q".repeat(40);
    const row = { msg: "ref " + secret, note: { title: "z".repeat(1000) + secret }, [secret]: "private" };
    const safe = sanitizeRecord(rec(row));
    expect(safe).toMatchObject({ msg: "[redacted]", note: "[redacted]" });
    expect(JSON.stringify(safe)).not.toContain("amk_");
    expect(JSON.stringify(safe)).not.toContain("private");
    const line = logLine("info", "fixture", "ref " + secret, row);
    expect(line).not.toContain("amk_");
    expect(line).not.toContain("private");
    expect(JSON.parse(line).msg).toBe("ref [redacted]");
  });
  it("redacts credentials, emails and secret-named fields, and flattens objects", () => {
    const out = sanitizeRecord(rec({ email: "ada@example.com", auth: "Bearer abc", jwt: "eyJhbGciOi.eyJzdWIiOi.sig", apiKey: "x", refresh_token: "y", nested: { a: 1 }, n: Number.NaN, u: undefined, error: "rate_limited" }));
    expect(out).toMatchObject({ email: "[redacted]", auth: "[redacted]", jwt: "[redacted]", apiKey: "[redacted]", refresh_token: "[redacted]", nested: '{"a":1}', n: "NaN", error: "rate_limited" });
    expect("u" in out).toBe(false);
  });
});

describe("axiomSink", () => {
  it("batches records to the dataset's ingest URL with the token", async () => {
    const { f, calls } = fakeFetch();
    const sink = axiomSink({ dataset: "admetos-logs", token: "xaat-test", fetch: f, maxBatch: 2 });
    sink.write(rec({ msg: "a" }));
    sink.write(rec({ msg: "debug only", level: "debug" }));
    sink.write(rec({ msg: "b" }));
    sink.write(rec({ msg: "c" }));
    await sink.flush();
    expect(calls.map((c) => c.url)).toEqual(["https://api.axiom.co/v1/datasets/admetos-logs/ingest", "https://api.axiom.co/v1/datasets/admetos-logs/ingest"]);
    expect(calls[0]!.headers.authorization).toBe("Bearer xaat-test");
    expect(calls.flatMap((c) => (c.body as LogRecord[]).map((r) => r.msg))).toEqual(["a", "b", "c"]);
    expect(sink.stats()).toMatchObject({ sent: 3, queued: 0 });
  });

  it("keeps a refused batch for the next flush and drops the oldest when full", async () => {
    const { f } = fakeFetch(503);
    const sink = axiomSink({ dataset: "d", token: "t", fetch: f, maxQueue: 2 });
    sink.write(rec({ msg: "1" }));
    sink.write(rec({ msg: "2" }));
    sink.write(rec({ msg: "3" }));
    await sink.flush();
    expect(sink.stats()).toMatchObject({ queued: 2, dropped: 1, failed: 2 });
  });

  it("uses an edge region's ingest path", () => {
    expect(axiomIngestUrl("https://us-east-1.aws.edge.axiom.co", "logs")).toBe("https://us-east-1.aws.edge.axiom.co/v1/ingest/logs");
  });
});

describe("the installed sink", () => {
  it("receives every createLogger line with its trace id", async () => {
    const sink = memorySink();
    installLogSink(sink);
    const log = createLogger("accounts");
    await inTrace("accounts", async () => log.warn("slow", { ms: 900, token: "secret" }));
    expect(sink.records).toHaveLength(1);
    expect(sink.records[0]).toMatchObject({ level: "warn", service: "accounts", msg: "slow", ms: 900, token: "[redacted]" });
    expect(sink.records[0]!.traceId).toMatch(/^[0-9a-f]{32}$/);
    await flushLogs();
  });

  it("comes from env through tracingFromEnv, and Axiom takes spans when no OTLP endpoint is set", () => {
    tracingFromEnv({});
    expect(activeLogSink()).toBeUndefined();
    expect(activeRecorder()).toBeUndefined();
    tracingFromEnv({ AXIOM_TOKEN: "xaat-1", AXIOM_DATASET: "logs", AXIOM_TRACES_DATASET: "traces" });
    expect(activeLogSink()).toBeDefined();
    expect(activeRecorder()).toBeDefined();
    expect(logsFromEnv({ AXIOM_TOKEN: "xaat-1" })).toBeUndefined();
  });

  it("keeps unchanged queues and rotates only the exporters affected by a binding change", () => {
    const env = { AXIOM_TOKEN: "fixture", AXIOM_DATASET: "logs", AXIOM_TRACES_DATASET: "traces" };
    const first = tracingFromEnv(env);
    const logs = activeLogSink();
    expect(first).toBeDefined();
    expect(logs).toBeDefined();
    expect(tracingFromEnv({ ...env })).toBe(first);
    expect(activeLogSink()).toBe(logs);
    env.AXIOM_TRACES_DATASET = "new-traces";
    const second = tracingFromEnv(env);
    expect(second).not.toBe(first);
    expect(activeLogSink()).toBe(logs);
    env.AXIOM_TOKEN = "rotated";
    expect(tracingFromEnv(env)).not.toBe(second);
    expect(activeLogSink()).not.toBe(logs);
    const explicit = { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.invalid" };
    const recorder = tracingFromEnv(explicit);
    const sink = activeLogSink();
    explicit.AXIOM_TOKEN = "new-logs-only";
    expect(tracingFromEnv(explicit)).toBe(recorder);
    expect(activeLogSink()).not.toBe(sink);
    const headers = { ...explicit, OTEL_EXPORTER_OTLP_HEADERS: "x-site=test" };
    const changed = tracingFromEnv(headers);
    expect(changed).not.toBe(recorder);
    headers.OTEL_EXPORTER_OTLP_HEADERS = "x-site=staging";
    expect(tracingFromEnv(headers)).not.toBe(changed);
    expect(tracingFromEnv({})).toBeUndefined();
    expect(activeLogSink()).toBeUndefined();
  });

  it("prints through the console sink without throwing on bad input", () => {
    const lines: string[] = [];
    const sink = consoleSink((l) => lines.push(l));
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    sink.write(rec({ cyclic }));
    expect(JSON.parse(lines[0]!)).toMatchObject({ msg: "hello", cyclic: "[unserializable]" });
  });
});
