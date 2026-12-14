import { ObjectCard, RESIDENTS_APP, parseUrn } from "@admetos/contracts";

/**
 * Whether the agent layer hosts an agent (ADR 0076), read from the bus's
 * graph with the installation's machine token (`events:read`): a live
 * resident record (`urn:admetos:agents:resident:…`, a card that is not
 * stopped) says it is this Govern agent (`same_as`). The bus indexes a record
 * only from its own app's events, so only the agent layer can say it.
 */
export function hostedAgents(opts: { eventsUrl: string; token: (orgId: string, scopes: string[]) => Promise<string>; fetch: typeof fetch }): (orgId: string, agentId: string) => Promise<boolean> {
  const base = opts.eventsUrl.replace(/\/+$/, "");
  return async (orgId, agentId) => {
    const urn = `urn:admetos:govern:agent:${agentId}`;
    const res = await opts.fetch(`${base}/v1/links?urn=${encodeURIComponent(urn)}&direction=incoming&limit=200`, {
      headers: { authorization: `Bearer ${await opts.token(orgId, ["events:read"])}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`graph HTTP ${res.status}`);
    const body = (await res.json()) as { incoming?: unknown };
    return hostsAgent(Array.isArray(body.incoming) ? body.incoming : []);
  };
}

/** The graph's incoming links of a Govern agent name a live resident of the agent layer as the same agent. */
export function hostsAgent(incoming: readonly unknown[]): boolean {
  return incoming.some((l) => {
    const link = l as { rel?: unknown; urn?: unknown; object?: unknown };
    if (link.rel !== "same_as" || typeof link.urn !== "string") return false;
    const from = parseUrn(link.urn);
    if (from?.app !== RESIDENTS_APP || from.kind !== "resident") return false;
    const card = ObjectCard.safeParse(link.object);
    return card.success && card.data.is === "agent" && card.data.status !== "stopped";
  });
}
