import { credential, privateJson, segment } from "./private-json.js";
import { serviceBase } from "./request-base.js";
import { CHANNEL_PATTERN, SubscribeGrant, channelOrg, type EventEnvelope } from "@admetos/contracts";

/**
 * Realtime is a provider-neutral port. The platform ships an Ably adapter and
 * an in-memory adapter; nothing outside an adapter imports a vendor SDK, and
 * the Ably adapter uses Ably's REST API over fetch so it runs on Workers.
 *
 * Realtime carries notifications, never truth: the event store (or the
 * product's own database) is the source of record. A dropped realtime message
 * costs a refresh, not data.
 */
export interface RealtimePublisher {
  publish(channel: string, name: string, data: unknown): Promise<void>;
}

export interface RealtimeTokenIssuer {
  /** Mint a subscribe-only token for the named channels of one org. */
  issueSubscribeToken(grant: SubscribeGrant): Promise<{ token: string; expiresAt: number }>;
}

export type RealtimeProvider = RealtimePublisher & RealtimeTokenIssuer;

function assertChannel(channel: string) {
  if (!CHANNEL_PATTERN.test(channel)) throw new Error(`invalid channel: ${channel}`);
}

export function assertGrantIsSingleOrg(grant: SubscribeGrant) {
  for (const c of grant.channels) {
    assertChannel(c);
    if (channelOrg(c) !== grant.orgId) throw new Error(`channel ${c} is outside org ${grant.orgId}`);
  }
}

/** Fan an event out to the org-wide and per-app channels. */
export async function publishEvent(publisher: RealtimePublisher, e: EventEnvelope): Promise<void> {
  const app = e.source.slice("adm://".length).split("/")[0];
  const summary = { id: e.id, type: e.type, subject: e.subject, time: e.time, source: e.source };
  await Promise.all([
    publisher.publish(`org:${e.orgid}:events`, e.type, summary),
    publisher.publish(`org:${e.orgid}:app:${app}`, e.type, summary),
  ]);
}

/**
 * How a browser listens: a subscribe token becomes one Server-Sent Events URL
 * the page opens with a plain `EventSource`, so no vendor SDK reaches the
 * client and swapping providers changes only this adapter. `origin` is what
 * the page's Content-Security-Policy must allow for `connect-src`. The token
 * rides in the URL (EventSource sends no headers): it is subscribe-only, names
 * one org's channels and lasts at most an hour.
 */
export interface RealtimeBrowserFeed {
  origin: string;
  url(token: string, channels: string[]): string;
}

/** Ably's SSE endpoint. Each message is a nudge to refetch, never data to render. */
export function ablyBrowserFeed(opts: { baseUrl?: string } = {}): RealtimeBrowserFeed {
  const base = new URL(serviceBase(opts.baseUrl ?? "https://realtime.ably.io"));
  return {
    origin: base.origin,
    url(token, channels) {
      for (const c of channels) assertChannel(c);
      const url = new URL("/sse", base);
      url.searchParams.set("v", "1.2");
      url.searchParams.set("channels", channels.join(","));
      url.searchParams.set("accessToken", token);
      return url.toString();
    },
  };
}

type Fetch = typeof fetch;

/** Ably over REST. apiKey is "<keyName>:<keySecret>" and stays server-side. */
export function ablyProvider(opts: { apiKey: string; fetch?: Fetch; baseUrl?: string }): RealtimeProvider {
  const doFetch = opts.fetch ?? fetch;
  const base = serviceBase(opts.baseUrl ?? "https://rest.ably.io");
  const sep = opts.apiKey.indexOf(":");
  if (sep < 1 || sep === opts.apiKey.length - 1 || !credential(opts.apiKey)) throw new Error("Ably key must be keyName:keySecret");
  const keyName = opts.apiKey.slice(0, sep);
  const basic = `Basic ${btoa(opts.apiKey)}`;

  return {
    async publish(channel, name, data) {
      assertChannel(channel);
      const { status } = await privateJson(doFetch, `${base}/channels/${encodeURIComponent(channel)}/messages`, {
        method: "POST",
        headers: { authorization: basic, "content-type": "application/json" },
        body: JSON.stringify({ name, data }),
      }, 64 * 1024, 5_000, { discard: true });
      if (status >= 300) throw new Error(`ably publish failed: ${status}`);
    },
    async issueSubscribeToken(input) {
      const grant = SubscribeGrant.parse(input);
      assertGrantIsSingleOrg(grant);
      const capability = Object.fromEntries(grant.channels.map((c) => [c, ["subscribe"]]));
      const { data, status } = await privateJson(doFetch, `${base}/keys/${segment(keyName)}/requestToken`, {
        method: "POST",
        headers: { authorization: basic, "content-type": "application/json" },
        body: JSON.stringify({
          keyName,
          clientId: grant.clientId,
          capability: JSON.stringify(capability),
          ttl: grant.ttlSeconds * 1000,
          timestamp: Date.now(),
        }),
      }, 64 * 1024, 5_000);
      if (status !== 200 || !credential(data.token) || typeof data.expires !== "number" ||
          !Number.isSafeInteger(data.expires) || data.expires <= 0) throw new Error(`ably token request failed: ${status}`);
      return { token: data.token, expiresAt: data.expires };
    },
  };
}

/** In-memory provider for tests and for running the platform with no vendor. */
export function memoryProvider() {
  const messages: { channel: string; name: string; data: unknown }[] = [];
  const listeners = new Map<string, Set<(m: { name: string; data: unknown }) => void>>();
  const provider: RealtimeProvider & {
    messages: typeof messages;
    subscribe(channel: string, fn: (m: { name: string; data: unknown }) => void): () => void;
  } = {
    messages,
    async publish(channel, name, data) {
      assertChannel(channel);
      messages.push({ channel, name, data });
      for (const fn of listeners.get(channel) ?? []) fn({ name, data });
    },
    async issueSubscribeToken(input) {
      const grant = SubscribeGrant.parse(input);
      assertGrantIsSingleOrg(grant);
      return { token: `mem.${grant.orgId}.${grant.channels.join(",")}`, expiresAt: Date.now() + grant.ttlSeconds * 1000 };
    },
    subscribe(channel, fn) {
      const set = listeners.get(channel) ?? new Set();
      set.add(fn);
      listeners.set(channel, set);
      return () => set.delete(fn);
    },
  };
  return provider;
}
