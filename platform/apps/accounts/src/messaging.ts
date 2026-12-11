import { z } from "zod";
import {
  ACCOUNTS_APP,
  HandleView,
  MESSAGING_AUDIENCE,
  MESSAGING_INTERNAL_TOKEN_TTL_SECONDS,
  MESSAGING_LIFECYCLE_SCOPE,
  MESSAGING_LIFECYCLE_TYPES,
  MESSAGING_MANAGE_SCOPE,
  MessagingChannel,
  QuietHours,
  type Destination,
  type EventEnvelope,
} from "@admetos/contracts";
import type { BusPublisher, OutboxOrg } from "./outbox.js";

/**
 * Accounts' side of account messaging (ADR 0037): the Messaging page's calls
 * to the messaging service, and the lifecycle events that end routing when
 * Accounts ends the access behind it.
 *
 * Accounts calls the service as itself, with tokens it signs (auth.ts
 * `messagingToken`, `messagingLifecycleToken`): `app` = accounts and an
 * internal scope no product can be granted. A manage token names the person
 * at the page and a workspace they are a member of: handles belong to the
 * person, routes and grants to that workspace. The tokens never reach the browser.
 */

export interface MessagingOptions {
  /** The messaging service's origin, e.g. https://messaging.admetos.org. */
  url: string;
  fetch?: typeof fetch;
}

const TIMEOUT_MS = 8000;

function claims(issuer: string, org: OutboxOrg, sub: string, role: string, scope: string, jti: string) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    iss: issuer,
    aud: MESSAGING_AUDIENCE,
    sub,
    client_id: ACCOUNTS_APP,
    app: ACCOUNTS_APP,
    scope,
    org: { id: org.id, slug: org.slug, name: org.name, role },
    iat,
    exp: iat + MESSAGING_INTERNAL_TOKEN_TTL_SECONDS,
    jti,
  };
}

/** Claims of the page's token: the person at it, in one workspace they belong to (auth.ts `messagingToken`). */
export function messagingManageClaims(issuer: string, org: OutboxOrg, person: { id: string; role: string }, jti: string) {
  return claims(issuer, org, person.id, person.role, MESSAGING_MANAGE_SCOPE, jti);
}

/** Claims of Accounts' lifecycle token for one workspace (auth.ts `messagingLifecycleToken`). */
export function messagingLifecycleClaims(issuer: string, org: OutboxOrg, jti: string) {
  return claims(issuer, org, ACCOUNTS_APP, "app", MESSAGING_LIFECYCLE_SCOPE, jti);
}

const State = z.object({
  channels: z.array(MessagingChannel),
  handles: z.array(HandleView),
  quietHours: QuietHours.nullable(),
  defaultOrg: z.string().nullable(),
  routes: z.array(z.object({ org: z.string(), destination: z.string(), approvals: z.boolean() })),
  grants: z.array(z.object({ org: z.string(), sender: z.string() })),
});
export type MessagingState = z.infer<typeof State>;

const Installs = z.object({
  providers: z.array(z.string()),
  installs: z.array(z.object({ provider: z.string(), id: z.string(), name: z.string().nullable().optional(), installedAt: z.number().optional() })),
});
export type MessagingInstalls = z.infer<typeof Installs>;

/** A refusal from the service, with its code; the page shows its own words for it. */
export class MessagingRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`messaging ${status} ${code}`);
  }
}

/** The service's manage API, with a manage token for one person in one workspace. */
export function messagingManager(opts: MessagingOptions, token: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    const res = await (opts.fetch ?? fetch)(new URL(path, opts.url), {
      method,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    if (res.status === 204) return undefined;
    const json = (await res.json().catch(() => ({}))) as { error?: unknown };
    if (!res.ok) throw new MessagingRefused(res.status, typeof json.error === "string" ? json.error : "failed");
    return json;
  };
  const handle = (r: unknown) => z.object({ handle: HandleView }).parse(r).handle;
  const h = (id: string) => `/v1/manage/handles/${encodeURIComponent(id)}`;
  return {
    state: async (): Promise<MessagingState> => State.parse(await call("GET", "/v1/manage/state")),
    add: async (req: { channel: MessagingChannel; address?: string }) => handle(await call("POST", "/v1/manage/handles", req)),
    confirm: async (id: string, code: string) => handle(await call("POST", `${h(id)}/confirm`, { code })),
    update: async (id: string, change: { primary?: true; approvals?: boolean }) => handle(await call("PATCH", h(id), change)),
    remove: async (id: string) => void (await call("DELETE", h(id))),
    quietHours: async (q: QuietHours | null) => void (await (q ? call("PUT", "/v1/manage/quiet-hours", q) : call("DELETE", "/v1/manage/quiet-hours"))),
    route: async (destination: Destination | null, approvals: boolean) => void (await (destination ? call("PUT", "/v1/manage/route", { destination, approvals }) : call("DELETE", "/v1/manage/route"))),
    makeDefault: async () => void (await call("PUT", "/v1/manage/default")),
    /** The workspace's provider installs (a Slack workspace bound to it), and the providers it can add. */
    installs: async (): Promise<MessagingInstalls> => Installs.parse(await call("GET", "/v1/manage/installs")),
    /** Starts a provider's install for the workspace (owner or admin): the provider's consent page to send the person to. */
    startInstall: async (provider: string) => z.object({ url: z.string() }).parse(await call("POST", `/v1/manage/installs/${encodeURIComponent(provider)}`)).url,
    /** Removes a provider install from the workspace (owner or admin); the service revokes its token at the provider. */
    removeInstall: async (provider: string, id: string) => void (await call("DELETE", `/v1/manage/installs/${encodeURIComponent(provider)}/${encodeURIComponent(id)}`)),
  };
}

const LIFECYCLE = new Set<string>(MESSAGING_LIFECYCLE_TYPES);

/**
 * The outbox's publisher, plus the messaging service: the lifecycle events
 * that end access (a member removed, an app removed, an agent revoked, a
 * workspace deleted, a person erased) also go to its `/v1/lifecycle`. A
 * failed delivery throws, so the outbox sends the batch again; the bus and
 * the service both ignore an event id they already have.
 */
export function withMessagingLifecycle(bus: BusPublisher, opts: MessagingOptions & { token: (org: OutboxOrg) => Promise<string> }): BusPublisher {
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
      if (!res.ok) throw new Error(`messaging lifecycle HTTP ${res.status}`);
    },
  };
}
