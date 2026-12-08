import { EVENTS_AUDIENCE, EventEnvelope } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";

/**
 * The gateway's own events on the bus (`com.admetos.mcp.*`, source
 * `adm://mcp`): today only `call.compensated` (ADR 0032 decision 7). The
 * gateway is a platform publisher, so its first-party client gets an
 * `events:publish` token in every org without an installation.
 */
export interface CallEvents {
  publish(orgId: string, event: EventEnvelope): Promise<void>;
}

/** Events kept in process, for tests and the offline demo. */
export function memoryCallEvents(): CallEvents & { published: EventEnvelope[]; failNext: number } {
  const out = {
    published: [] as EventEnvelope[],
    failNext: 0,
    async publish(_orgId: string, event: EventEnvelope) {
      if (out.failNext > 0) {
        out.failNext--;
        throw new Error("bus unavailable");
      }
      out.published.push(EventEnvelope.parse(event));
    },
  };
  return out;
}

/** The bus over HTTP, with the gateway's machine token per org, cached until shortly before it expires. */
export function httpCallEvents(opts: { issuer: string; clientId: string; clientSecret: string; eventsUrl: string; fetch: typeof fetch; timeoutMs?: number }): CallEvents {
  const tokens = new Map<string, { token: string; until: number }>();
  const timeout = opts.timeoutMs ?? 5000;
  const tokenFor = async (orgId: string) => {
    const cached = tokens.get(orgId);
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({ issuer: opts.issuer, clientId: opts.clientId, clientSecret: opts.clientSecret, org: orgId, resource: EVENTS_AUDIENCE, scopes: ["events:publish"], fetch: opts.fetch, signal: AbortSignal.timeout(timeout) });
    tokens.set(orgId, { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 30) * 1000 });
    return t.access_token;
  };
  return {
    async publish(orgId, event) {
      const res = await opts.fetch(`${opts.eventsUrl.replace(/\/$/, "")}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${await tokenFor(orgId)}`, "content-type": "application/json" },
        body: JSON.stringify({ events: [event] }),
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`bus HTTP ${res.status}`);
    },
  };
}
