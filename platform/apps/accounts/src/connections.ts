import { z } from "zod";
import {
  ACCOUNTS_APP,
  CONNECTIONS_AUDIENCE,
  CONNECTIONS_INTERNAL_TOKEN_TTL_SECONDS,
  CONNECTIONS_LIFECYCLE_SCOPE,
  CONNECTIONS_LIFECYCLE_TYPES,
  CONNECTIONS_MANAGE_SCOPE,
  type FileMeetingDay,
  fileMeetingReply,
  ConnectionOwner,
  ConnectionStatus,
  Grantee,
  SlackChannelsPageView,
  SlackChoiceView,
  TOKEN_LIFETIMES,
  granteeKey,
  type EventEnvelope,
} from "@admetos/contracts";
import { list } from "./installations.js";
import { readCapped } from "./operator.js";
import type { Db } from "./org.js";
import type { BusPublisher, OutboxOrg } from "./outbox.js";
import { onAppHost } from "./resolve.js";

/**
 * Accounts' side of account-level connections (ADR 0035): the connect
 * screen's calls to the connections service, and the lifecycle events that
 * end a connection when Accounts ends the access behind it.
 *
 * Accounts calls the service as itself, with tokens it signs (auth.ts
 * `connectionsToken`, `connectionsLifecycleToken`): `app` = accounts and an
 * internal scope no product can be granted. A manage token names the person
 * at the screen and their role, so the service applies its own rules about
 * who may connect, grant and disconnect. The tokens never reach the browser.
 */

export interface ConnectionsOptions {
  /** The connections service's origin, e.g. https://connections.admetos.org. */
  url: string;
  fetch?: typeof fetch;
}

const TIMEOUT_MS = 8000;
/** The most of an answer from the service this reads; a longer one is refused unread. */
const MAX_ANSWER_BYTES = 1024 * 1024;

function claims(issuer: string, org: OutboxOrg, sub: string, role: string, scope: string, jti: string) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: issuer,
    aud: CONNECTIONS_AUDIENCE,
    sub,
    client_id: ACCOUNTS_APP,
    app: ACCOUNTS_APP,
    scope,
    org: { id: org.id, slug: org.slug, name: org.name, role },
    iat,
    exp: iat + CONNECTIONS_INTERNAL_TOKEN_TTL_SECONDS,
    jti,
  };
}

/** Claims of the screen's token: the person at it, with their role in the org (auth.ts `connectionsToken`). */
export function connectionsManageClaims(issuer: string, org: OutboxOrg, person: { id: string; role: string }, jti: string) {
  return claims(issuer, org, person.id, person.role, CONNECTIONS_MANAGE_SCOPE, jti);
}

/** Claims of Accounts' lifecycle token for one workspace (auth.ts `connectionsLifecycleToken`). */
export function connectionsLifecycleClaims(issuer: string, org: OutboxOrg, jti: string) {
  return claims(issuer, org, ACCOUNTS_APP, "app", CONNECTIONS_LIFECYCLE_SCOPE, jti);
}

const ConnectionView = z.object({
  id: z.string(),
  toolkit: z.string(),
  owner: ConnectionOwner,
  status: ConnectionStatus,
  grants: z.array(Grantee),
  createdAt: z.number(),
  label: z.string().optional(),
  direct: z.boolean().optional(),
  token: z.enum(TOKEN_LIFETIMES).optional(),
  lastUsedAt: z.number().optional(),
});
export type ConnectionView = z.infer<typeof ConnectionView>;
const State = z.object({ instantEnabled: z.boolean(), connections: z.array(ConnectionView) });
export type ConnectionsState = z.infer<typeof State>;

const LinkAnswer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("next"), url: z.string().url() }),
  z.object({ kind: z.literal("linked") }),
  z.object({ kind: z.literal("refused"), reason: z.string() }),
]);
export type LinkAnswer = z.infer<typeof LinkAnswer>;

/**
 * The link cookie: which connection a browser is linking, in which org, and
 * the state only that browser holds (ADR 0045). The platforms return to one
 * registered URL with no org in it, so the cookie carries the way back.
 * `__Host-`: this origin only, https, path /. Lax: the return is a top-level
 * navigation from the platform's site.
 */
export const LINK_COOKIE = "__Host-adm_link";
export const LINK_COOKIE_TTL_SECONDS = 15 * 60;

export function linkCookie(v: { org: string; connection: string; state?: string | undefined; returnTo?: string | undefined }): string {
  const value = [v.org, v.connection, v.state ?? "", v.returnTo ? encodeURIComponent(v.returnTo) : ""].join(".");
  return `${LINK_COOKIE}=${value}; Path=/; Max-Age=${LINK_COOKIE_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export const CLEAR_LINK_COOKIE = `${LINK_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export function readLinkCookie(header: string | undefined): { org: string; connection: string; state: string; returnTo?: string } | undefined {
  const raw = header
    ?.split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${LINK_COOKIE}=`))
    ?.slice(LINK_COOKIE.length + 1);
  const m = raw?.match(/^([a-z0-9-]{1,40})\.(con_[0-9a-z]{26})\.([A-Za-z0-9_-]{0,128})\.([A-Za-z0-9%._~-]{0,2048})$/);
  if (!m) return undefined;
  let returnTo: string | undefined;
  try {
    returnTo = m[4] ? decodeURIComponent(m[4]) : undefined;
  } catch {
    returnTo = undefined;
  }
  return { org: m[1]!, connection: m[2]!, state: m[3]!, ...(returnTo ? { returnTo } : {}) };
}

/** What a platform may send back to the link route; nothing else is forwarded. */
const LINK_PARAMS = ["code", "state", "installation_id", "setup_action", "configurationId", "teamId", "next", "error", "error_description"] as const;

export function linkParams(query: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of LINK_PARAMS) {
    const v = query[k];
    if (typeof v === "string" && v.length <= 2048) out[k] = v;
  }
  return out;
}

/** A refusal from the service, with its code; the page shows its own words for it. */
export class ConnectionsRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** The service's own words, when it gave any. Relayed only scrubbed (app.ts, the JSON routes). */
    readonly description?: string,
  ) {
    super(`connections ${status} ${code}`);
  }
}

/** The service's manage API, with a manage token for one person in one org. */
export function connectionsManager(opts: ConnectionsOptions, token: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await (opts.fetch ?? fetch)(new URL(path, opts.url), {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    if (res.status === 204) return undefined;
    const text = await readCapped(res, MAX_ANSWER_BYTES);
    if (text === undefined) throw new ConnectionsRefused(502, "too_large");
    let json: { error?: unknown; message?: unknown } = {};
    try {
      json = text ? (JSON.parse(text) as typeof json) : {};
    } catch {
      json = {};
    }
    if (!res.ok) throw new ConnectionsRefused(res.status, typeof json.error === "string" ? json.error : "failed", typeof json.message === "string" ? json.message : undefined);
    return json;
  };
  const one = (r: unknown) => z.object({ connection: ConnectionView }).parse(r).connection;
  const grantPath = (id: string, g: Grantee) => `/v1/manage/connections/${encodeURIComponent(id)}/grants/${encodeURIComponent(granteeKey(g))}`;
  return {
    state: async (): Promise<ConnectionsState> => State.parse(await call("GET", "/v1/manage/state")),
    connect: async (req: { toolkit: string; owner: "person" | "org"; callbackUrl: string }) =>
      z.object({ connection: ConnectionView, redirectUrl: z.string().url(), state: z.string().optional() }).parse(await call("POST", "/v1/manage/connections", req)),
    /** One return from a developer platform, for the person who started the link (ADR 0045). */
    link: async (id: string, req: { state: string; redirectUri: string; params: Record<string, string> }) =>
      LinkAnswer.parse(await call("POST", `/v1/manage/connections/${encodeURIComponent(id)}/link`, req)),
    /** Where a Cloudflare notification destination for an org connection points, and its secret. Admins only; shown, never stored here. */
    webhook: async (id: string) => z.object({ url: z.string().url(), secret: z.string() }).parse(await call("GET", `/v1/manage/connections/${encodeURIComponent(id)}/webhook`)),
    disconnect: async (id: string) => void (await call("DELETE", `/v1/manage/connections/${encodeURIComponent(id)}`)),
    grant: async (id: string, g: Grantee) => one(await call("PUT", grantPath(id, g))),
    ungrant: async (id: string, g: Grantee) => one(await call("DELETE", grantPath(id, g))),
    setInstant: async (enabled: boolean) => void (await call("PUT", "/v1/manage/instant", { enabled })),
    filesMeetings: async (id: string, day: FileMeetingDay) => {
      const reply = fileMeetingReply(day, await call("POST", `/v1/manage/connections/${encodeURIComponent(id)}/files/meetings`, day));
      if (!reply) throw new ConnectionsRefused(502, "invalid_reply");
      return reply;
    },
    /** A page of the channels the person's own Slack link can read, with their choice (ADR 0069). Its owner only. */
    slackChannels: async (id: string, cursor?: string) =>
      SlackChannelsPageView.parse(await call("GET", `/v1/manage/connections/${encodeURIComponent(id)}/slack/channels${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`)),
    /** Replace the choice, made on `revision`; the revision goes through as it came. */
    chooseSlackChannels: async (id: string, req: { channels: string[]; revision: number }) =>
      SlackChoiceView.parse(await call("PUT", `/v1/manage/connections/${encodeURIComponent(id)}/slack/channels`, req)),
  };
}

const LIFECYCLE = new Set<string>(CONNECTIONS_LIFECYCLE_TYPES);

/**
 * The outbox's publisher, plus the connections service: the lifecycle events
 * that end access (a member removed, an app removed, an agent revoked, a
 * workspace deleted, a person erased) also go to `/v1/lifecycle`. A failed
 * delivery to either throws, so the outbox sends the batch again; the bus
 * and the service both ignore an event id they already have. It wraps the
 * bus rather than standing alone, so without the bus the events wait in the
 * outbox for both instead of reaching only one.
 */
export function withConnectionsLifecycle(
  bus: BusPublisher,
  opts: ConnectionsOptions & { token: (org: OutboxOrg) => Promise<string> },
): BusPublisher {
  return {
    async publish(org, events) {
      await bus.publish(org, events);
      const due = events.filter((e: EventEnvelope) => LIFECYCLE.has(e.type));
      if (!due.length) return;
      const res = await (opts.fetch ?? fetch)(new URL("/v1/lifecycle", opts.url), {
        method: "POST",
        headers: { authorization: `Bearer ${await opts.token(org)}`, "content-type": "application/json" },
        body: JSON.stringify({ events: due.map((e) => ({ id: e.id, type: e.type, orgid: e.orgid, data: e.data ?? {} })) }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!res.ok) throw new Error(`connections lifecycle HTTP ${res.status}`);
    },
  };
}

/**
 * Where "Done" goes back to: an https URL on a registered host of an app
 * installed in this org (homepage or redirect URIs), as the link resolver
 * checks them. Anything else is dropped, so the screen is never an open redirect.
 */
export async function returnTarget(db: Db, appIds: readonly string[], url: string | undefined): Promise<{ url: string; app: string; name: string } | undefined> {
  if (!url || url.length > 2048) return undefined;
  for (const appId of appIds) {
    const client = await db.findOne<{ name?: string | null; uri?: string | null; redirectUris?: unknown; disabled?: boolean | null }>({
      model: "oauthClient",
      where: [
        { field: "softwareId", value: appId },
        { field: "applicationType", value: "web" },
      ],
    });
    if (client && !client.disabled && onAppHost(url, [client.uri ?? "", ...list(client.redirectUris)])) return { url, app: appId, name: client.name ?? appId };
  }
  return undefined;
}
