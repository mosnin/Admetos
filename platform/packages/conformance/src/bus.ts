import { EventEnvelope, appFromSource, appFromType } from "@admetos/contracts";
import { parseTraceparent } from "./check.js";

/**
 * A fake Admetos platform for an app's outbound calls: the event bus at
 * `eventsUrl` and a recorder for every other request. Nothing leaves the
 * process. Hand `fetch` and `eventsUrl` to the code under test in place of the
 * real ones.
 *
 * `POST <eventsUrl>/v1/events` behaves as the bus does for what an app can
 * observe: it refuses an invalid envelope or one outside the app's namespace
 * with 400, stores one event per (org, idempotency key), and answers a repeat
 * with the first event's id. `failNext(n)` answers the next `n` publishes 503,
 * to make the app retry. Every other request is recorded and answered
 * `200 {}`.
 */
export interface RecordingBus {
  fetch: typeof fetch;
  eventsUrl: string;
  /** Every request the app made, in order. */
  requests: RecordedRequest[];
  /** Every event the app sent, including refused and failed attempts, with the attempt it came in. */
  sent: { attempt: number; status: number; event: unknown }[];
  /** What the bus kept: one per (org, idempotency key), else per (org, id). */
  stored: EventEnvelope[];
  /** Why each refused publish was refused. */
  refusals: string[];
  /** Answer the next `n` publishes 503. */
  failNext(n: number): void;
  /**
   * What is wrong with the events sent since `since` (an index into `sent`)
   * as reactions to `trigger` (ADR 0024): each carries an idempotency key,
   * names the trigger as its cause, keeps its correlation id and does not
   * lower its hop count.
   */
  reactionProblems(trigger: EventEnvelope, since?: number): string[];
}

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

export function recordingBus(opts: { app: string; eventsUrl?: string }): RecordingBus {
  const eventsUrl = opts.eventsUrl ?? "https://events.conformance.invalid";
  const requests: RecordedRequest[] = [];
  const sent: RecordingBus["sent"] = [];
  const stored: EventEnvelope[] = [];
  const refusals: string[] = [];
  const keys = new Map<string, string>();
  let failing = 0;
  let attempts = 0;

  const publish = (body: string): { status: number; json: unknown } => {
    const attempt = attempts++;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      refusals.push("body is not JSON");
      return { status: 400, json: { error: "invalid json" } };
    }
    const batch = (parsed as { events?: unknown }).events;
    if (!Array.isArray(batch) || batch.length === 0) {
      refusals.push("body has no events array");
      return { status: 400, json: { error: "events required" } };
    }
    if (failing > 0) {
      failing--;
      for (const event of batch) sent.push({ attempt, status: 503, event });
      return { status: 503, json: { error: "unavailable" } };
    }
    const problems: string[] = [];
    const events: EventEnvelope[] = [];
    batch.forEach((input, i) => {
      const e = EventEnvelope.safeParse(input);
      if (!e.success) return problems.push(`events[${i}]: ${e.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join(", ")}`);
      if (appFromSource(e.data.source) !== opts.app || appFromType(e.data.type) !== opts.app) return problems.push(`events[${i}]: ${opts.app} may not publish ${e.data.type} from ${e.data.source}`);
      events.push(e.data);
    });
    if (problems.length) {
      refusals.push(...problems);
      for (const event of batch) sent.push({ attempt, status: 400, event });
      return { status: 400, json: { error: problems.join("; ") } };
    }
    const accepted: string[] = [];
    const deduplicated: Record<string, string> = {};
    for (const e of events) {
      sent.push({ attempt, status: 200, event: e });
      const key = `${e.orgid}\u0000${e.idempotencykey ? `k:${e.idempotencykey}` : `i:${e.id}`}`;
      const first = keys.get(key);
      if (first) {
        accepted.push(first);
        if (first !== e.id) deduplicated[e.id] = first;
        continue;
      }
      keys.set(key, e.id);
      stored.push(e);
      accepted.push(e.id);
    }
    return { status: 200, json: { accepted, deduplicated } };
  };

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    requests.push({ url: req.url, method: req.method, headers, body });
    if (req.method === "POST" && req.url === `${eventsUrl}/v1/events`) {
      const { status, json } = publish(body);
      return Response.json(json, { status });
    }
    return Response.json({});
  };

  return {
    fetch: fakeFetch as typeof fetch,
    eventsUrl,
    requests,
    sent,
    stored,
    refusals,
    failNext(n) {
      failing = n;
    },
    reactionProblems(trigger, since = 0) {
      const problems: string[] = [];
      const hop = trigger.hopcount ?? 0;
      const correlation = trigger.correlationid ?? trigger.id;
      sent.slice(since).forEach(({ event }, i) => {
        const e = EventEnvelope.safeParse(event);
        if (!e.success) return;
        const where = `sent[${since + i}] ${e.data.type}`;
        if (!e.data.idempotencykey) problems.push(`${where}: no idempotencykey`);
        if (e.data.causationid !== trigger.id) problems.push(`${where}: causationid is ${e.data.causationid ?? "absent"}, not the trigger ${trigger.id}`);
        if (e.data.correlationid !== correlation) problems.push(`${where}: correlationid is ${e.data.correlationid ?? "absent"}, not ${correlation}`);
        if ((e.data.hopcount ?? 0) <= hop) problems.push(`${where}: hopcount ${e.data.hopcount ?? 0} is not above the trigger's ${hop}`);
      });
      return problems;
    },
  };
}

/** Requests whose `traceparent` is missing or not valid W3C trace context. */
export function untracedRequests(requests: readonly RecordedRequest[]): string[] {
  return requests.filter((r) => !parseTraceparent(r.headers.traceparent)).map((r) => `${r.method} ${r.url}`);
}
