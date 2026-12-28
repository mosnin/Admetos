import {
  ADMETOS_ISSUER,
  CONNECTIONS_AUDIENCE,
  ConnectionActor,
  EXECUTE_ERRORS, ExecuteRequest, TOOLKIT_KINDS,
  type ExecuteResult,
  type ToolkitStatus,
  type ToolSchema,
} from "@admetos/contracts";
import * as z from "zod";
import { segment } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { serviceRequests } from "./service-request.js";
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

const Toolkit = z.object({ slug: z.string(), name: z.string(), kind: z.enum(TOOLKIT_KINDS), usable: z.boolean() });
const Tool = z.object({
  slug: z.string(), name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()),
});
const Execution = z.object({
  ok: z.boolean(), data: z.unknown().optional(),
  error: z.object({ code: z.enum(EXECUTE_ERRORS), message: z.string() }).optional(),
  receipt: z.string().min(1), source: z.enum(["connection", "instant"]).optional(),
  connection: z.string().optional(), credits: z.number().nonnegative().optional(),
  traceId: z.string().optional(), etag: z.string().optional(),
}).refine((result) => result.ok === (result.error === undefined));

function checked<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ConnectionsError(0, "invalid_response", "Malformed connections response");
  return parsed.data;
}

export function connectionsClient(opts: ConnectionsClientOptions) {
  const request = serviceRequests({
    url: opts.url ?? CONNECTIONS_URL, token: opts.token, fetch: opts.fetch, timeoutMs: DEADLINE_MS,
    failure: (status, code) => new ConnectionsError(status, code, "Connections " + code),
  });

  const actorQuery = (actor?: Actor) => (actor ? `actor=${encodeURIComponent(`${ConnectionActor.parse(actor).kind}:${actor.id}`)}` : "");

  return {
    /** Every catalog toolkit, and whether the caller can use it now. */
    async toolkits(opts: { actor?: Actor; signal?: AbortSignal } = {}): Promise<ToolkitStatus[]> {
      const q = actorQuery(opts.actor);
      const data = await request("GET", `/v1/toolkits${q ? `?${q}` : ""}`, undefined, { signal: opts.signal });
      return checked(Toolkit.array(), data.toolkits);
    },
    /** The tools of the toolkits asked for that the caller can use, with input schemas, for the product's own agents. */
    async tools(toolkits: string[], opts: { actor?: Actor; signal?: AbortSignal } = {}): Promise<ToolSchema[]> {
      const q = [`toolkits=${encodeURIComponent(toolkits.join(","))}`, actorQuery(opts.actor)].filter(Boolean).join("&");
      const data = await request("GET", `/v1/tools?${q}`, undefined, { signal: opts.signal });
      return checked(Tool.array(), data.tools);
    },
    /**
     * Run one tool. A refusal or a tool failure is an answer (`ok: false` with
     * a closed `error.code`), not an exception; only a transport or auth
     * failure throws `ConnectionsError`.
     */
    async execute(req: { tool: string; arguments?: Record<string, unknown>; actor?: Actor; connection?: string }, opts: { signal?: AbortSignal } = {}): Promise<ExecuteResult> {
      const body: ExecuteRequest = { tool: req.tool, arguments: req.arguments ?? {}, ...(req.actor ? { actor: req.actor as ExecuteRequest["actor"] } : {}), ...(req.connection ? { connection: req.connection } : {}) };
      const parsed = ExecuteRequest.safeParse(body);
      if (!parsed.success) throw new ConnectionsError(0, "invalid_argument", "Invalid connections request");
      return checked(Execution, await request("POST", "/v1/execute", parsed.data, { signal: opts.signal }));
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
  const { issuer = ADMETOS_ISSUER, clientId, clientSecret, fetch: fetcher } = opts;
  const cache = new Map<string, { token: string; until: number }>();
  const pending = new Map<string, Promise<string>>();
  const get = async (org: string): Promise<string> => {
    if (typeof org !== "string" || !org || org.length > 128 || org.trim() !== org) {
      throw new ConnectionsError(0, "invalid_argument", "Expected a workspace");
    }
    const hit = cache.get(org);
    const start = Date.now();
    if (hit && hit.until > start) return hit.token;
    cache.delete(org);
    const inflight = pending.get(org);
    if (inflight) return inflight;
    if (pending.size >= 32) throw new ConnectionsError(0, "capacity_exhausted", "Too many token requests");
    const task = appToken({
      issuer, clientId, clientSecret, org, resource: CONNECTIONS_AUDIENCE,
      scopes: ["connections:read", "connections:use"], fetch: fetcher,
    }).then((t) => {
      if (pending.get(org) !== task) throw new ConnectionsError(0, "aborted", "Grant invalidated");
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      cache.set(org, { token: t.access_token, until: start + Math.max(0, Math.min(300, t.expires_in) - 30) * 1000 });
      return t.access_token;
    }).finally(() => { if (pending.get(org) === task) pending.delete(org); });
    pending.set(org, task);
    return task;
  };
  return Object.assign(get, {
    /** Clear the local credential on a grant change. Also invalidate an in-flight mint. */
    clear(org?: string) {
      if (org === undefined) { cache.clear(); pending.clear(); }
      else { cache.delete(org); pending.delete(org); }
    },
  });
}

/**
 * Where a product sends a person to connect something: the Admetos screen for
 * the workspace, optionally opened on one toolkit, coming back to `returnTo`
 * (accepted only on a redirect host of an app installed in that workspace).
 */
export function connectUrl(opts: { org: string; toolkit?: string; returnTo?: string; accountsUrl?: string }): string {
  const url = new URL(`/orgs/${segment(opts.org)}/connections`, serviceBase(opts.accountsUrl ?? ADMETOS_ISSUER));
  if (opts.toolkit) url.searchParams.set("toolkit", opts.toolkit);
  if (opts.returnTo) url.searchParams.set("return_to", opts.returnTo);
  return url.toString();
}
