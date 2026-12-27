import { mcpGraphRoute } from "@admetos/contracts";
import { readJson } from "@admetos/sdk/mcp-wire";
import type { Graph, GraphLinks, GraphObject } from "./gateway.js";
import type { GraphNeighbourhood, GraphNodeView } from "./brief.js";

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The workspace's shared graph at the event bus (`GET /v1/objects/:urn`,
 * `GET /v1/links`, the Graph's `/v1/graph/nodes/:urn` and
 * `/v1/graph/neighbours`, ADR 0067, and the fitness ledger, ADR 0068), read with the gateway's graph token for the caller's org.
 * Redirects are never followed, so the token cannot leave for another host.
 */
export function httpGraph(opts: { eventsUrl: string; fetch?: typeof fetch }): Graph {
  const doFetch = opts.fetch ?? fetch;
  const base = new URL(opts.eventsUrl).origin;

  async function get(path: string, token: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const res = await doFetch(`${base}${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" }, redirect: "manual", signal });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`the graph answered ${res.status}`);
    return await readJson(res, MAX_BODY_BYTES, signal) as Record<string, unknown>;
  }

  return {
    async object(token, urn, signal) {
      return (await get(mcpGraphRoute.object(urn), token, signal)) as GraphObject | null;
    },
    async links(token, urn, q, signal) {
      const body = await get(mcpGraphRoute.links(urn, q), token, signal);
      if (!body) throw new Error("the graph has no links endpoint");
      return body as unknown as GraphLinks;
    },
    async node(token, urn, signal) {
      return (await get(mcpGraphRoute.node(urn), token, signal)) as unknown as GraphNodeView | null;
    },
    async fitness(token, q, signal) {
      const body = await get(mcpGraphRoute.fitness(q), token, signal);
      if (!body && !q.urn) throw new Error("the graph has no fitness endpoint");
      return body as never;
    },
    async neighbours(token, urn, q, signal) {
      const body = await get(mcpGraphRoute.neighbours(urn, q), token, signal);
      if (!body) throw new Error("the graph has no neighbours endpoint");
      return body as unknown as GraphNeighbourhood;
    },
  };
}
