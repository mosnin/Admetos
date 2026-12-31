import { productReply } from "./privacy.js";
import { GRAPH_LIMITS } from "@admetos/contracts";
import { AdmetosError, PRIVATE_FETCH, assertResponse, parseWireJson, readUtf8, serviceBase } from "@admetos/sdk/http";
import type { Graph, GraphLinks, GraphObject } from "./gateway.js";
import type { GraphNeighbourhood, GraphNodeView } from "./brief.js";

const MAX_BODY_BYTES = GRAPH_LIMITS.graphBytes;

/**
 * The workspace's shared graph at the event bus (`GET /v1/objects/:urn`,
 * `GET /v1/links`, the Graph's `/v1/graph/nodes/:urn` and
 * `/v1/graph/neighbours`, ADR 0067, and the fitness ledger, ADR 0068), read with the gateway's graph token for the caller's org.
 * Redirects are never followed, so the token cannot leave for another host.
 */
export function httpGraph(opts: { eventsUrl: string; fetch?: typeof fetch }): Graph {
  const doFetch = opts.fetch ?? fetch;
  const base = serviceBase(opts.eventsUrl);

  async function get(path: string, token: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    if (signal.aborted) throw new AdmetosError("aborted");
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, { ...PRIVATE_FETCH, headers: { authorization: `Bearer ${token}`, accept: "application/json" }, signal });
    } catch {
      throw new AdmetosError(signal.aborted ? "aborted" : "unavailable", true);
    }
    assertResponse(res, base + path, signal);
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      if (res.status === 404) return null;
      throw new Error(`the graph answered ${res.status}`);
    }
    try {
      const text = await readUtf8(res, MAX_BODY_BYTES, signal);
      const data: unknown = parseWireJson(text.replace(/^\uFEFF/, ""));
      if (data !== null && typeof data === "object" && !Array.isArray(data)) return productReply(data, [token]).value as Record<string, unknown>;
    } catch (error) {
      if (error instanceof AdmetosError) throw new AdmetosError(error.code, true, res.status);
      // Runtime syntax errors may contain fragments of a workspace record.
    }
    throw new AdmetosError("invalid_response", true, res.status);
  }

  return {
    async object(token, urn, signal) {
      return (await get(`/v1/objects/${urn}`, token, signal)) as GraphObject | null;
    },
    async links(token, urn, q, signal) {
      const params = new URLSearchParams({ urn, view: "related", direction: q.direction, limit: String(q.limit) });
      if (q.after) params.set("after", q.after);
      const body = await get(`/v1/links?${params}`, token, signal);
      if (!body) throw new Error("the graph has no links endpoint");
      return body as unknown as GraphLinks;
    },
    async node(token, urn, signal) {
      return (await get(`/v1/graph/nodes/${urn}`, token, signal)) as unknown as GraphNodeView | null;
    },
    async fitness(token, q, signal) {
      const params = new URLSearchParams({ days: String(q.days) });
      if (q.urn) return (await get(`/v1/fitness/agents/${q.urn}?${params}`, token, signal)) as never;
      params.set("limit", String(q.limit));
      const body = await get(`/v1/fitness/agents?${params}`, token, signal);
      if (!body) throw new Error("the graph has no fitness endpoint");
      return body as never;
    },
    async neighbours(token, urn, q, signal) {
      const params = new URLSearchParams({ urn, view: "brief", depth: String(q.depth), limit: String(q.limit) });
      const body = await get(`/v1/graph/neighbours?${params}`, token, signal);
      if (!body) throw new Error("the graph has no neighbours endpoint");
      return body as unknown as GraphNeighbourhood;
    },
  };
}
