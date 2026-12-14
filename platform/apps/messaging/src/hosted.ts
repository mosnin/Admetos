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
 * - the Govern agent, live in its own card, says it is that same resident
 *   (`same_as`, its newest such link), which only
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
    const headers = { authorization: `Bearer ${await opts.token(orgId, ["events:read"])}`, accept: "application/json" };
    const read = (path: string) => opts.fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(5_000), redirect: "error" });
    const [own, links] = await Promise.all([read(`/v1/objects/${encodeURIComponent(urn)}`), read(`/v1/links?urn=${encodeURIComponent(urn)}&direction=both&limit=200`)]);
    // A Govern agent the graph no longer holds (deleted, or never published) hosts nothing.
    if (own.status === 404 || links.status === 404) return false;
    if (!own.ok) throw new Error(`graph HTTP ${own.status}`);
    if (!links.ok) throw new Error(`graph HTTP ${links.status}`);
    const object = ((await own.json()) as { card?: unknown }).card;
    const body = (await links.json()) as { incoming?: unknown; outgoing?: unknown };
    return hostsAgent(Array.isArray(body.incoming) ? body.incoming : [], Array.isArray(body.outgoing) ? body.outgoing : [], object);
  };
}

/**
 * A live resident of the agent layer says it is this Govern agent, and the Govern agent, itself live
 * (its own card active: not suspended, revoked or deleted), says now that it is that resident.
 *
 * The graph keeps links until a `.deleted`, so a Govern agent moved to another resident still holds
 * its old `same_as`: only its newest link to a resident counts. And a link outlives a suspension or
 * a revocation, so the agent's own card must say it is active.
 */
export function hostsAgent(incoming: readonly unknown[], outgoing: readonly unknown[], governCard: unknown): boolean {
  const own = ObjectCard.safeParse(governCard);
  if (!own.success || own.data.is !== "agent" || (own.data.status !== undefined && own.data.status !== "active")) return false;
  const current = currentResident(outgoing);
  if (!current) return false;
  return incoming.some((l) => {
    const link = l as { rel?: unknown; urn?: unknown; object?: unknown };
    if (link.rel !== "same_as" || link.urn !== current) return false;
    const card = ObjectCard.safeParse(link.object);
    return card.success && card.data.is === "agent" && card.data.status !== "stopped";
  });
}

/** The resident the Govern agent's newest `same_as` names, or null. Ties on time go to the later event id. */
function currentResident(outgoing: readonly unknown[]): string | null {
  let best: { urn: string; time: string; eventId: string } | null = null;
  for (const l of outgoing) {
    const link = l as { rel?: unknown; urn?: unknown; time?: unknown; eventId?: unknown };
    if (link.rel !== "same_as" || typeof link.urn !== "string" || !isResident(link.urn)) continue;
    const time = typeof link.time === "string" ? link.time : "";
    const eventId = typeof link.eventId === "string" ? link.eventId : "";
    if (!best || time > best.time || (time === best.time && eventId > best.eventId)) best = { urn: link.urn, time, eventId };
  }
  return best?.urn ?? null;
}

function isResident(urn: string): boolean {
  const from = parseUrn(urn);
  return from?.app === RESIDENTS_APP && from.kind === "resident";
}
