import { CallCompensatedData, EVENTS_AUDIENCE, EventEnvelope, MCP_EVENT_TYPES, MCP_GATEWAY_APP, journalUrn } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import type { JournalEntry } from "./journal.js";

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

/**
 * An entry's `call.compensated` (ADR 0032 decision 7), or undefined when it
 * has none to send: the inverse has not ended, or it was sent. The id and
 * idempotency key come from the entry, so the gateway and the journal's alarm
 * sending it twice is one event on the bus.
 */
export function compensatedEvent(entry: JournalEntry, at: number, traceId: string = entry.traceId): EventEnvelope | undefined {
  if (!entry.eventPending || !("call" in entry.compensation) || (entry.status !== "compensated" && entry.status !== "failed")) return undefined;
  const data = CallCompensatedData.parse({
    org: entry.orgId,
    call: entry.id,
    app: entry.app,
    tool: entry.tool,
    inverse: entry.compensation.call.tool,
    outcome: entry.status,
    ...(entry.status === "failed" && entry.reason ? { reason: entry.reason.toLowerCase().replace(/[^a-z_:0-9-]/g, "_").slice(0, 64) } : {}),
    of: { kind: entry.principal.kind, id: entry.principal.id },
    by: entry.undoneBy ?? { kind: entry.principal.kind, id: entry.principal.id },
    ...(entry.compensationReceiptId ? { receipt: entry.compensationReceiptId } : {}),
  });
  return EventEnvelope.parse({
    specversion: "1.0",
    id: `cmp_${entry.id.slice(4)}`,
    idempotencykey: entry.id,
    source: `adm://${MCP_GATEWAY_APP}`,
    type: MCP_EVENT_TYPES.callCompensated,
    time: new Date(at).toISOString(),
    subject: journalUrn(entry.id),
    datacontenttype: "application/json",
    data,
    orgid: entry.orgId,
    actortype: "system",
    actorid: MCP_GATEWAY_APP,
    traceparent: `00-${traceId}-${spanHex()}-01`,
  });
}

function spanHex(): string {
  for (;;) {
    const id = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (/[^0]/.test(id)) return id;
  }
}
