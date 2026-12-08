import { RESIDENTS_APP, spendPeriod, type EventEnvelope } from "@admetos/contracts";
import { createEvent } from "@admetos/sdk/events";
import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import { tracedFetch } from "@admetos/sdk/trace";

/**
 * Agents that live outside Admetos, brought into the registry (ADR 0055).
 *
 * The agent layer reads each platform's own list with a key the org
 * connected, and publishes one `external_agent` record per agent it finds,
 * as its own records: `urn:admetos:agents:external_agent:<platform>.<id>`.
 * They are `observed`: Admetos shows them, adds up what is known, and can
 * hold them in the registry, but cannot pause them at the source. Nothing
 * is written back to a platform. An agent the platform stops listing is
 * published as deleted.
 *
 * Protocols, as their documentation states them (verified 2026-12):
 * - OpenAI: `GET /v1/agents` (beta header `OpenAI-Beta: agents=v1`), project
 *   scoped, cursor `after`, list `{data, has_more, last_id}`.
 * - Anthropic: `GET /v1/agents` (beta `managed-agents-2026-04-01`), cursor
 *   `page`, `{data, next_page}`, `archived_at` set on an archived agent.
 * - Letta: `GET /v1/agents/`, bearer key, cursor `after`, an array.
 * - A2A: one agent per card at `/.well-known/agent-card.json` (protocol 1.0),
 *   required `name`, `description`, `version`, `supportedInterfaces`.
 */

export const EXTERNAL_KIND = "external_agent";
export const EXTERNAL_EVENT_TYPES = {
  updated: "com.admetos.agents.external_agent.updated",
  deleted: "com.admetos.agents.external_agent.deleted",
} as const;

export interface ExternalAgent {
  platform: "openai" | "anthropic" | "letta" | "a2a";
  id: string;
  name: string;
  status?: "active" | "paused" | "stopped";
  lastActiveAt?: string;
}

export interface ExternalSource {
  platform: ExternalAgent["platform"];
  list(signal: AbortSignal): Promise<ExternalAgent[]>;
}

/** Most agents read from one source per sync. A source with more is listed in part, and nothing past the cap is reported deleted. */
export const MAX_SOURCE_AGENTS = 500;

type Fetch = typeof fetch;
const PAGE = 100;

async function getJson(f: Fetch, url: string, headers: Record<string, string>, signal: AbortSignal): Promise<unknown> {
  const res = await f(url, { headers: { accept: "application/json", ...headers }, redirect: "manual", signal });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

const iso = (v: unknown): string | undefined => {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v * 1000).toISOString();
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return undefined;
};

export function openaiSource(o: { key: () => Promise<string>; baseUrl?: string; fetch?: Fetch }): ExternalSource {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    platform: "openai",
    async list(signal) {
      const out: ExternalAgent[] = [];
      let after: string | undefined;
      while (out.length < MAX_SOURCE_AGENTS) {
        const url = `${o.baseUrl ?? "https://api.openai.com"}/v1/agents?limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
        const body = (await getJson(f, url, { authorization: `Bearer ${await o.key()}`, "openai-beta": "agents=v1" }, signal)) as { data?: { id: string; name?: string | null; created_at?: number }[]; has_more?: boolean; last_id?: string };
        for (const a of body.data ?? []) out.push({ platform: "openai", id: a.id, name: a.name || a.id });
        if (!body.has_more || !body.last_id) break;
        after = body.last_id;
      }
      return out.slice(0, MAX_SOURCE_AGENTS);
    },
  };
}

export function anthropicSource(o: { key: () => Promise<string>; baseUrl?: string; fetch?: Fetch }): ExternalSource {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    platform: "anthropic",
    async list(signal) {
      const out: ExternalAgent[] = [];
      let page: string | undefined;
      while (out.length < MAX_SOURCE_AGENTS) {
        const url = `${o.baseUrl ?? "https://api.anthropic.com"}/v1/agents?limit=${PAGE}${page ? `&page=${encodeURIComponent(page)}` : ""}`;
        const body = (await getJson(f, url, { "x-api-key": await o.key(), "anthropic-version": "2023-06-01", "anthropic-beta": "managed-agents-2026-04-01" }, signal)) as {
          data?: { id: string; name?: string; archived_at?: string | null; updated_at?: string }[];
          next_page?: string | null;
        };
        for (const a of body.data ?? []) {
          const last = iso(a.updated_at);
          out.push({ platform: "anthropic", id: a.id, name: a.name || a.id, status: a.archived_at ? "stopped" : "active", ...(last ? { lastActiveAt: last } : {}) });
        }
        if (!body.next_page) break;
        page = body.next_page;
      }
      return out.slice(0, MAX_SOURCE_AGENTS);
    },
  };
}

export function lettaSource(o: { key: () => Promise<string>; baseUrl?: string; fetch?: Fetch }): ExternalSource {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    platform: "letta",
    async list(signal) {
      const out: ExternalAgent[] = [];
      let after: string | undefined;
      while (out.length < MAX_SOURCE_AGENTS) {
        const url = `${o.baseUrl ?? "https://api.letta.com"}/v1/agents/?limit=${PAGE}${after ? `&after=${encodeURIComponent(after)}` : ""}`;
        const body = (await getJson(f, url, { authorization: `Bearer ${await o.key()}` }, signal)) as { id: string; name?: string; last_run_completion?: string | null; updated_at?: string }[];
        if (!Array.isArray(body) || body.length === 0) break;
        for (const a of body) {
          const last = iso(a.last_run_completion ?? a.updated_at);
          out.push({ platform: "letta", id: a.id, name: a.name || a.id, ...(last ? { lastActiveAt: last } : {}) });
        }
        if (body.length < PAGE) break;
        after = body[body.length - 1]!.id;
      }
      return out.slice(0, MAX_SOURCE_AGENTS);
    },
  };
}

/** An A2A agent, by the card it serves. The URL must be public https: the same check as a webhook endpoint. */
export function a2aSource(o: { baseUrl: string; fetch?: Fetch }): ExternalSource {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    platform: "a2a",
    async list(signal) {
      const checked = checkWebhookEndpoint(o.baseUrl);
      if (!checked.ok) throw new Error(`refused: ${checked.reason}`);
      const card = (await getJson(f, new URL("/.well-known/agent-card.json", checked.url).toString(), {}, signal)) as { name?: unknown; version?: unknown };
      if (typeof card.name !== "string" || !card.name) throw new Error("not an agent card");
      // One card is one agent; its address is its identity.
      return [{ platform: "a2a", id: checked.url.host, name: card.name.slice(0, 200), status: "active" }];
    },
  };
}

/** The local id of an external agent's record: URN-safe, and stable for the same platform and id. */
export async function externalLocalId(a: Pick<ExternalAgent, "platform" | "id">): Promise<string> {
  const plain = `${a.platform}.${a.id}`;
  if (/^[A-Za-z0-9._~-]{1,128}$/.test(plain)) return plain;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(plain)));
  return `${a.platform}.h${[...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const externalUrn = async (a: Pick<ExternalAgent, "platform" | "id">) => `urn:admetos:${RESIDENTS_APP}:${EXTERNAL_KIND}:${await externalLocalId(a)}`;

/**
 * One sync of one source: a card for every agent listed, and a deletion for
 * every agent seen last time and not now. Ids derive from the agent and the
 * content, so syncing twice with nothing changed publishes the same events
 * (the bus keeps one). A source that fails publishes nothing: an outage is
 * never read as every agent being deleted.
 */
export async function syncSource(
  org: string,
  source: ExternalSource,
  previous: ReadonlySet<string>,
  now: number,
  signal: AbortSignal,
): Promise<{ events: EventEnvelope[]; seen: Set<string> }> {
  const agents = await source.list(signal);
  const seen = new Set<string>();
  const events: EventEnvelope[] = [];
  const time = new Date(now).toISOString();
  for (const a of agents) {
    const urn = await externalUrn(a);
    seen.add(urn);
    const object = { is: "agent", title: a.name.slice(0, 200), platform: a.platform, health: "unknown", ...(a.status ? { status: a.status } : {}), ...(a.lastActiveAt ? { lastActiveAt: a.lastActiveAt } : {}) };
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${urn}|${JSON.stringify(object)}|${spendPeriod(now)}`)));
    events.push(
      createEvent({
        id: `ext_${[...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`,
        source: `adm://${RESIDENTS_APP}`,
        type: EXTERNAL_EVENT_TYPES.updated,
        orgid: org,
        subject: urn,
        time,
        actortype: "system",
        actorid: RESIDENTS_APP,
        data: { object },
      }),
    );
  }
  // Only a complete listing can say an agent is gone.
  if (agents.length < MAX_SOURCE_AGENTS) {
    for (const urn of previous) {
      if (seen.has(urn) || !urn.includes(`:${EXTERNAL_KIND}:${source.platform}.`)) continue;
      events.push(
        createEvent({
          id: `ext_del_${urn.split(":").pop()!.replace(/[^A-Za-z0-9]/g, "").slice(0, 80)}_${now}`,
          source: `adm://${RESIDENTS_APP}`,
          type: EXTERNAL_EVENT_TYPES.deleted,
          orgid: org,
          subject: urn,
          time,
          actortype: "system",
          actorid: RESIDENTS_APP,
        }),
      );
    }
  } else {
    for (const urn of previous) seen.add(urn);
  }
  return { events, seen };
}
