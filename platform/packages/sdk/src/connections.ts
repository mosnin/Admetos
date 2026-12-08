import {
  ADMETOS_ISSUER,
  CONNECTIONS_AUDIENCE,
  ConnectionActor,
  type ExecuteRequest,
  type ExecuteResult,
  type ToolkitStatus,
  type ToolSchema,
} from "@admetos/contracts";
import { appToken } from "./auth.js";

/**
 * A product's client for Admetos connections (ADR 0035): the apps a person or
 * the workspace connected once in Admetos, used through one API instead of a
 * vendor key of the product's own. The token is a machine token at
 * `CONNECTIONS_AUDIENCE` (see `connectionsTokens`) or a person's token at that
 * audience; the service decides what each connection's grants allow.
 */

export const CONNECTIONS_URL = "https://connections.admetos.org";
const DEADLINE_MS = 30_000;

export class ConnectionsError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface ConnectionsClientOptions {
  /** The connections service's origin. Defaults to `CONNECTIONS_URL`. */
  url?: string;
  /** A token at `CONNECTIONS_AUDIENCE` for the workspace the call is in, fetched per call (cache it in the source). */
  token: () => string | Promise<string>;
  fetch?: typeof fetch;
}

type Actor = { kind: "person" | "agent"; id: string };

/** The current trace from `@admetos/sdk/trace`, if it is loaded and a trace is current (read without importing it). */
function currentTraceparent(): string | undefined {
  const read = (globalThis as Record<symbol, unknown>)[Symbol.for("@admetos/sdk/trace.currentTraceparent")];
  return typeof read === "function" ? (read as () => string | undefined)() : undefined;
}

export function connectionsClient(opts: ConnectionsClientOptions) {
  const base = (opts.url ?? CONNECTIONS_URL).replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;

  async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const traceparent = currentTraceparent();
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await opts.token()}`,
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(traceparent ? { traceparent } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch {
      throw new ConnectionsError(0, "unreachable", "the connections service did not answer");
    }
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new ConnectionsError(res.status, typeof json.error === "string" ? json.error : `http_${res.status}`, typeof json.message === "string" ? json.message : `connections answered ${res.status}`);
    return json as T;
  }

  const actorQuery = (actor?: Actor) => (actor ? `actor=${encodeURIComponent(`${ConnectionActor.parse(actor).kind}:${actor.id}`)}` : "");

  return {
    /** Every catalog toolkit, and whether the caller can use it now. */
    async toolkits(opts: { actor?: Actor; signal?: AbortSignal } = {}): Promise<ToolkitStatus[]> {
      const q = actorQuery(opts.actor);
      return (await request<{ toolkits: ToolkitStatus[] }>("GET", `/v1/toolkits${q ? `?${q}` : ""}`, undefined, opts.signal)).toolkits;
    },
    /** The tools of the toolkits asked for that the caller can use, with input schemas, for the product's own agents. */
    async tools(toolkits: string[], opts: { actor?: Actor; signal?: AbortSignal } = {}): Promise<ToolSchema[]> {
      const q = [`toolkits=${encodeURIComponent(toolkits.join(","))}`, actorQuery(opts.actor)].filter(Boolean).join("&");
      return (await request<{ tools: ToolSchema[] }>("GET", `/v1/tools?${q}`, undefined, opts.signal)).tools;
    },
    /**
     * Run one tool. A refusal or a tool failure is an answer (`ok: false` with
     * a closed `error.code`), not an exception; only a transport or auth
     * failure throws `ConnectionsError`.
     */
    async execute(req: { tool: string; arguments?: Record<string, unknown>; actor?: Actor; connection?: string }, opts: { signal?: AbortSignal } = {}): Promise<ExecuteResult> {
      const body: ExecuteRequest = { tool: req.tool, arguments: req.arguments ?? {}, ...(req.actor ? { actor: req.actor as ExecuteRequest["actor"] } : {}), ...(req.connection ? { connection: req.connection } : {}) };
      return request<ExecuteResult>("POST", "/v1/execute", body, opts.signal);
    },
  };
}
export type ConnectionsClient = ReturnType<typeof connectionsClient>;

/**
 * Machine tokens at `CONNECTIONS_AUDIENCE` for one product, cached per org
 * until shortly before they expire. The product's manifest requests
 * `connections:read` and `connections:use`, and the org's installation
 * granted them.
 */
export function connectionsTokens(opts: { issuer?: string; clientId: string; clientSecret: string; fetch?: typeof fetch }) {
  const cache = new Map<string, { token: string; until: number }>();
  return async (org: string): Promise<string> => {
    const hit = cache.get(org);
    if (hit && hit.until > Date.now()) return hit.token;
    const t = await appToken({
      issuer: opts.issuer ?? ADMETOS_ISSUER,
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      org,
      resource: CONNECTIONS_AUDIENCE,
      scopes: ["connections:read", "connections:use"],
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    cache.set(org, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
}

/**
 * Where a product sends a person to connect something: the Admetos screen for
 * the workspace, optionally opened on one toolkit, coming back to `returnTo`
 * (accepted only on a redirect host of an app installed in that workspace).
 */
export function connectUrl(opts: { org: string; toolkit?: string; returnTo?: string; accountsUrl?: string }): string {
  const url = new URL(`/orgs/${encodeURIComponent(opts.org)}/connections`, opts.accountsUrl ?? ADMETOS_ISSUER);
  if (opts.toolkit) url.searchParams.set("toolkit", opts.toolkit);
  if (opts.returnTo) url.searchParams.set("return_to", opts.returnTo);
  return url.toString();
}
