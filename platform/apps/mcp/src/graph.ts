import type { Graph, GraphLinks, GraphObject } from "./gateway.js";

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The workspace's shared graph at the event bus (`GET /v1/objects/:urn`,
 * `GET /v1/links`), read with the gateway's graph token for the caller's org.
 * Redirects are never followed, so the token cannot leave for another host.
 */
export function httpGraph(opts: { eventsUrl: string; fetch?: typeof fetch }): Graph {
  const doFetch = opts.fetch ?? fetch;
  const base = new URL(opts.eventsUrl).origin;

  async function get(path: string, token: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const res = await doFetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "manual", signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`the graph answered ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new Error("graph response too large");
    return JSON.parse(text) as Record<string, unknown>;
  }

  return {
    async object(token, urn, signal) {
      return (await get(`/v1/objects/${urn}`, token, signal)) as GraphObject | null;
    },
    async links(token, urn, q, signal) {
      const params = new URLSearchParams({ urn, direction: q.direction, limit: String(q.limit) });
      if (q.after) params.set("after", q.after);
      const body = await get(`/v1/links?${params}`, token, signal);
      if (!body) throw new Error("the graph has no links endpoint");
      return body as unknown as GraphLinks;
    },
  };
}
