import { ObjectCard, RESIDENTS_APP, parseUrn } from "@admetos/contracts";

/**
 * Whether the agent layer hosts an agent (ADR 0076), read from the bus's
 * graph with the installation's machine token (`events:read`). Two records
 * must say it, each in its own namespace, which the bus indexes only from that
 * namespace's own app:
 *
 * - a live resident (`urn:admetos:agents:resident:…`, a card that is not
 *   stopped) says it is this Govern agent (`same_as`), which only the agent
 *   layer can publish; and
 * - the Govern agent says it is that same resident (`same_as`), which only
 *   Govern can publish, and does only for an agent it provisioned for that
 *   resident (Govern's `admetos_specialists`, key `r-<id>`).
 *
 * So a compromised agent layer cannot claim an agent Govern did not provision
 * for it, and Govern alone cannot make an agent a resident.
 */
export function hostedAgents(opts: { eventsUrl: string; token: (orgId: string, scopes: string[]) => Promise<string>; fetch: typeof fetch }): (orgId: string, agentId: string) => Promise<boolean> {
  const base = opts.eventsUrl.replace(/\/+$/, "");
  return async (orgId, agentId) => {
    const urn = `urn:admetos:govern:agent:${agentId}`;
    const res = await opts.fetch(`${base}/v1/links?urn=${encodeURIComponent(urn)}&direction=both&limit=200`, {
      headers: { authorization: `Bearer ${await opts.token(orgId, ["events:read"])}`, accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`graph HTTP ${res.status}`);
    const body = (await res.json()) as { incoming?: unknown; outgoing?: unknown };
    return hostsAgent(Array.isArray(body.incoming) ? body.incoming : [], Array.isArray(body.outgoing) ? body.outgoing : []);
  };
}

/** A live resident of the agent layer says it is this Govern agent, and the Govern agent says it is that resident. */
export function hostsAgent(incoming: readonly unknown[], outgoing: readonly unknown[]): boolean {
  const vouched = new Set(
    outgoing.flatMap((l) => {
      const link = l as { rel?: unknown; urn?: unknown };
      return link.rel === "same_as" && typeof link.urn === "string" && isResident(link.urn) ? [link.urn] : [];
    }),
  );
  return incoming.some((l) => {
    const link = l as { rel?: unknown; urn?: unknown; object?: unknown };
    if (link.rel !== "same_as" || typeof link.urn !== "string" || !isResident(link.urn) || !vouched.has(link.urn)) return false;
    const card = ObjectCard.safeParse(link.object);
    return card.success && card.data.is === "agent" && card.data.status !== "stopped";
  });
}

function isResident(urn: string): boolean {
  const from = parseUrn(urn);
  return from?.app === RESIDENTS_APP && from.kind === "resident";
}
