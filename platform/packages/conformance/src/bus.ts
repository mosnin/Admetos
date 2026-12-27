import { ADMETOS_ISSUER, EventEnvelope, QuietWatch, RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA, recordViewOf, canonicalJson, appFromSource, appFromType, matchesFilter } from "@admetos/contracts";
import { appAudience } from "@admetos/sdk";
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
 * to make the app retry. The separate record-views route also checks valid
 * complete projections and conflicts. It does not implement Graph reads.
 *
 * `POST <issuer>/oauth2/token` answers a client credentials or refresh token
 * grant as Accounts does, with a short-lived token (`expires_in` 300) the bus
 * does not verify, so an app's real publish path, which mints a machine token
 * first, runs as is. Without `issuer` any origin's `/oauth2/token` answers.
 * `/v1/subscriptions` lists, creates (returning the signing secret once) and
 * deletes subscriptions in the org the bearer token names, as the bus's API
 * does. Each subscription gets its own
 * secret, kept in `secrets`; `secretFor(event)` answers the one a delivery of
 * that event goes out under, for `AppUnderTest.webhookSecret`.
 *
 * Every other request is recorded and answered `200 {}`.
 */
export interface RecordingBus {
  fetch: typeof fetch;
  eventsUrl: string;
  /** Every request the app made, in order. */
  requests: RecordedRequest[];
  /** Every event the app sent, including refused and failed attempts, with the attempt it came in and its request (an index into `requests`). */
  sent: { attempt: number; status: number; event: unknown; request: number }[];
  /** What the bus kept: one per (org, idempotency key), else per (org, id). */
  stored: EventEnvelope[];
  /** Why each refused publish was refused. */
  refusals: string[];
  /** Every token the token endpoint issued, in order. */
  tokens: IssuedToken[];
  /** The subscriptions the app holds now: created through the API and not deleted. */
  subscriptions: FakeSubscription[];
  /** The signing secret of every subscription created, by subscription id, deleted ones included. */
  secrets: Record<string, string>;
  /**
   * The secret a delivery of `event` goes out under: that of the newest
   * subscription the app holds whose filter matches the event's type, in the
   * event's org (a subscription made with a token naming no org matches
   * every org). Undefined when none does.
   */
  secretFor(event: Pick<EventEnvelope, "type" | "orgid">): string | undefined;
  /** Answer the next `n` publishes 503. */
  failNext(n: number): void;
  /**
   * How the bus answers from now on (ADR 0060): `ok` as above; `unavailable`
   * answers every publish 503; `refuse` answers every publish 422 `cycle`, a
   * refusal no attempt changes; `down` makes every request, the token
   * endpoint's included, throw as a network failure would. `failNext` still
   * applies first.
   */
  setMode(mode: BusMode): void;
  /**
   * What is wrong with the events sent since `since` (an index into `sent`)
   * as reactions to `trigger` (ADR 0024): each carries an idempotency key,
   * names the trigger as its cause, keeps its correlation id and does not
   * lower its hop count. `only` narrows them to these entries of `sent`.
   */
  reactionProblems(trigger: EventEnvelope, since?: number, only?: readonly RecordingBus["sent"][number][]): string[];
}

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  /** Whether the call passed `init.signal`, the only way a fetch gets a deadline. A Request object's own signal is not counted: every Request has one. */
  deadline: boolean;
}

/** How the fake bus answers (`RecordingBus.setMode`). */
export type BusMode = "ok" | "unavailable" | "refuse" | "down";

export interface IssuedToken {
  grantType: string;
  clientId: string;
  org: string | null;
  resource: string;
  scope: string;
  accessToken: string;
}

export interface FakeSubscription {
  id: string;
  filter: string;
  endpoint: string;
  createdAt: number;
  /** The quiet watch it declared (ADR 0039), as the bus stores it. */
  quiet?: QuietWatch;
  /** The org of the token that created it; null when the token named none. */
  org: string | null;
}

/** Seconds a token from the fake token endpoint lives, as Accounts' machine and bus tokens do. */
export const FAKE_TOKEN_TTL_SECONDS = 300;

const b64url = (s: string) => btoa(s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

export function recordingBus(opts: {
  app: string;
  eventsUrl?: string;
  /** Accounts' origin, e.g. `mockIssuer().issuer`. Without it any origin's `/oauth2/token` answers. */
  issuer?: string;
  /** The scopes the installation granted; a token carries the requested ones among them. Defaults to the bus scopes. */
  scopes?: string[];
}): RecordingBus {
  const eventsUrl = opts.eventsUrl ?? "https://events.conformance.invalid";
  const granted = opts.scopes ?? ["events:publish", "events:subscribe"];
  const tokens: IssuedToken[] = [];
  const subscriptions: FakeSubscription[] = [];
  const secrets: Record<string, string> = {};
  const requests: RecordedRequest[] = [];
  const sent: RecordingBus["sent"] = [];
  const stored: EventEnvelope[] = [];
  const refusals: string[] = [];
  const keys = new Map<string, string>();
  let failing = 0;
  let mode: BusMode = "ok";
  let attempts = 0;
  let created = 0;

  const publish = (body: string, request: number, views: boolean): { status: number; json: unknown } => {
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
    if (failing > 0 || mode === "unavailable") {
      if (failing > 0) failing--;
      for (const event of batch) sent.push({ attempt, status: 503, event, request });
      return { status: 503, json: { error: "unavailable" } };
    }
    if (mode === "refuse") {
      for (const event of batch) sent.push({ attempt, status: 422, event, request });
      refusals.push("refused: cycle");
      return { status: 422, json: { error: "causal cycle", code: "cycle" } };
    }
    const problems: string[] = [];
    const events: EventEnvelope[] = [];
    batch.forEach((input, i) => {
      const e = EventEnvelope.safeParse(input);
      if (!e.success) return problems.push(`events[${i}]: ${e.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join(", ")}`);
      if (appFromSource(e.data.source) !== opts.app || appFromType(e.data.type) !== opts.app) return problems.push(`events[${i}]: ${opts.app} may not publish ${e.data.type} from ${e.data.source}`);
      if (views !== (e.data.dataschema === RECORD_VIEW_SCHEMA) ||
          (views && !recordViewOf(e.data, opts.app, e.data.orgid))) {
        return problems.push("Unsupported record view or publication path");
      }
      events.push(e.data);
    });
    if (problems.length) {
      refusals.push(...problems);
      for (const event of batch) sent.push({ attempt, status: 400, event, request });
      return { status: 400, json: { error: problems.join("; ") } };
    }
    if (views) {
      // Check the entire request before storing any of it. Include its own prefix.
      const prior = [...stored];
      for (const e of events) {
        const conflict = prior.some((p) => {
          if (p.orgid !== e.orgid) return false;
          if (p.id === e.id) return p.dataschema !== e.dataschema || p.type !== e.type ||
            p.subject !== e.subject || p.idempotencykey !== e.idempotencykey ||
            Date.parse(p.time) !== Date.parse(e.time) || canonicalJson(p.data) !== canonicalJson(e.data);
          return (e.idempotencykey !== undefined && p.idempotencykey === e.idempotencykey) ||
            (p.dataschema === RECORD_VIEW_SCHEMA && p.subject === e.subject && p.data!.revision === e.data!.revision);
        });
        if (conflict) {
          refusals.push("record_view_conflict");
          for (const event of batch) sent.push({ attempt, status: 422, event, request });
          return { status: 422, json: { error: "record_view_conflict" } };
        }
        prior.push(e);
      }
    }
    const accepted: string[] = [];
    const deduplicated: Record<string, string> = {};
    for (const e of events) {
      sent.push({ attempt, status: 200, event: e, request });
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
    return { status: 200, json: { accepted, deduplicated, ...(views ? { viewVersion: 1 } : {}) } };
  };

  /** The token endpoint's answer to a client credentials or refresh token grant (specs/tokens.md). */
  const token = (body: string, headers: Record<string, string>): { status: number; json: unknown } => {
    const form = new URLSearchParams(body);
    const basic = /^basic\s+(.+)$/i.exec(headers.authorization ?? "");
    const clientId = basic ? decodeURIComponent(atob(basic[1]!).split(":")[0] ?? "") : (form.get("client_id") ?? "");
    if (!clientId) return { status: 401, json: { error: "invalid_client" } };
    const grantType = form.get("grant_type") ?? "";
    if (grantType !== "client_credentials" && grantType !== "refresh_token") return { status: 400, json: { error: "unsupported_grant_type" } };
    if (grantType === "refresh_token" && !form.get("refresh_token")) return { status: 400, json: { error: "invalid_request" } };
    const org = form.get("org");
    if (grantType === "client_credentials" && !org) return { status: 400, json: { error: "invalid_request", error_description: "org is required" } };
    const resource = form.get("resource") ?? appAudience(opts.app);
    const asked = form.get("scope")?.split(/\s+/).filter(Boolean);
    const scope = (asked ? granted.filter((s) => asked.includes(s)) : granted).join(" ");
    if (!scope) return { status: 400, json: { error: "invalid_scope" } };
    const iat = Math.floor(Date.now() / 1000);
    const claims = { iss: opts.issuer ?? ADMETOS_ISSUER, sub: clientId, aud: resource, client_id: clientId, app: opts.app, scope, iat, exp: iat + FAKE_TOKEN_TTL_SECONDS, jti: crypto.randomUUID(), ...(org ? { org: { id: org, slug: org, name: org, role: "app" } } : {}) };
    // JWT-shaped so an app that reads `exp` can, but signed by nothing: the bus does not verify it.
    const accessToken = `${b64url(JSON.stringify({ alg: "ES256", typ: "at+jwt", kid: "conformance-bus" }))}.${b64url(JSON.stringify(claims))}.${b64url("not-signed")}`;
    tokens.push({ grantType, clientId, org, resource, scope, accessToken });
    return {
      status: 200,
      json: {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: FAKE_TOKEN_TTL_SECONDS,
        scope,
        ...(grantType === "refresh_token" ? { refresh_token: `rt_conformance_${crypto.randomUUID()}` } : {}),
      },
    };
  };

  /**
   * `/v1/subscriptions` as the bus answers it, without grants: list, create,
   * delete, each in the org the token names, as the real bus scopes them. A
   * token sees and deletes only its own org's subscriptions; another org's
   * answer 404 as if they did not exist.
   */
  const subscriptionsApi = (method: string, id: string | undefined, body: string, headers: Record<string, string>): { status: number; json?: unknown } => {
    const org = bearerOrg(headers.authorization);
    const mine = subscriptions.filter((s) => s.org === org);
    if (id === undefined && method === "GET")
      return { status: 200, json: { subscriptions: mine.map((s) => ({ id: s.id, filter: s.filter, endpoint: s.endpoint, createdAt: s.createdAt, ...(s.quiet ? { quiet: s.quiet } : {}), status: "active", disabledAt: null, disabledReason: null })) } };
    if (id === undefined && method === "POST") {
      let input: { filter?: unknown; endpoint?: unknown; quiet?: unknown };
      try {
        input = JSON.parse(body);
      } catch {
        return { status: 400, json: { error: "body must be {filter, endpoint}" } };
      }
      if (typeof input.filter !== "string" || !input.filter || typeof input.endpoint !== "string" || !/^https:\/\//.test(input.endpoint)) return { status: 400, json: { error: "body must be {filter, endpoint}" } };
      const quiet = input.quiet === undefined ? undefined : QuietWatch.safeParse(input.quiet);
      if (quiet && !quiet.success) return { status: 400, json: { error: "quiet must be {after_seconds, match?}", issues: quiet.error.issues } };
      const sub = { id: `sub_conformance${++created}`, filter: input.filter, endpoint: input.endpoint, createdAt: Date.now(), ...(quiet ? { quiet: quiet.data } : {}) };
      const secret = `whsec_conformance_${crypto.randomUUID().replaceAll("-", "")}`;
      subscriptions.push({ ...sub, org });
      secrets[sub.id] = secret;
      return { status: 201, json: { ...sub, secret } };
    }
    if (id !== undefined && method === "DELETE") {
      const i = subscriptions.findIndex((s) => s.id === id && s.org === org);
      if (i === -1) return { status: 404, json: { error: "not found" } };
      subscriptions.splice(i, 1);
      return { status: 204 };
    }
    return { status: 405, json: { error: "method not allowed" } };
  };

  const isTokenEndpoint = (url: URL) => url.pathname === "/oauth2/token" && (opts.issuer === undefined || url.origin === new URL(opts.issuer).origin);

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
    const headers: Record<string, string> = {};
    req.headers.forEach((v, k) => (headers[k] = v));
    const request = requests.push({ url: req.url, method: req.method, headers, body, deadline: init?.signal != null }) - 1;
    if (mode === "down") throw new TypeError("fetch failed: the conformance bus is down");
    const url = new URL(req.url);
    const views = req.url === eventsUrl + RECORD_VIEW_PATH;
    if (req.method === "POST" && (views || req.url === `${eventsUrl}/v1/events`)) {
      const { status, json } = publish(body, request, views);
      return Response.json(json, { status });
    }
    if (req.method === "POST" && isTokenEndpoint(url)) {
      const { status, json } = token(body, headers);
      return Response.json(json, { status, headers: { "cache-control": "no-store" } });
    }
    const sub = req.url.startsWith(`${eventsUrl}/v1/subscriptions`) ? /^\/v1\/subscriptions(?:\/([^/]+))?$/.exec(url.pathname) : null;
    if (sub) {
      const { status, json } = subscriptionsApi(req.method, sub[1], body, headers);
      return json === undefined ? new Response(null, { status }) : Response.json(json, { status });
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
    tokens,
    subscriptions,
    secrets,
    secretFor(event) {
      const sub = [...subscriptions].reverse().find((s) => matchesFilter(s.filter, event.type) && (s.org === null || s.org === event.orgid));
      return sub ? secrets[sub.id] : undefined;
    },
    failNext(n) {
      failing = n;
    },
    setMode(m) {
      mode = m;
    },
    reactionProblems(trigger, since = 0, only) {
      const problems: string[] = [];
      const hop = trigger.hopcount ?? 0;
      const correlation = trigger.correlationid ?? trigger.id;
      const entries = sent.slice(since).filter((s) => !only || only.includes(s));
      entries.forEach((entry) => {
        const e = EventEnvelope.safeParse(entry.event);
        if (!e.success) return;
        const where = `sent[${sent.indexOf(entry)}] ${e.data.type}`;
        if (!e.data.idempotencykey) problems.push(`${where}: no idempotencykey`);
        if (e.data.causationid !== trigger.id) problems.push(`${where}: causationid is ${e.data.causationid ?? "absent"}, not the trigger ${trigger.id}`);
        if (e.data.correlationid !== correlation) problems.push(`${where}: correlationid is ${e.data.correlationid ?? "absent"}, not ${correlation}`);
        if ((e.data.hopcount ?? 0) <= hop) problems.push(`${where}: hopcount ${e.data.hopcount ?? 0} is not above the trigger's ${hop}`);
      });
      return problems;
    },
  };
}

/** The org a bearer token names, read from its claims without verifying them (the bus's own tokens are unsigned here). */
function bearerOrg(authorization: string | undefined): string | null {
  const token = /^bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { org?: { id?: unknown } };
    return typeof claims.org?.id === "string" ? claims.org.id : null;
  } catch {
    return null;
  }
}

/** Requests whose `traceparent` is missing or not valid W3C trace context. */
export function untracedRequests(requests: readonly RecordedRequest[]): string[] {
  return requests.filter((r) => !parseTraceparent(r.headers.traceparent)).map((r) => `${r.method} ${r.url}`);
}
