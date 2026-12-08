# 0055 Agent federation: one registry for every agent

Status: accepted (2026-12-08). Builds on ADRs 0011 (agent tokens), 0015 (the shared model), 0020 (lifecycle events), 0024 (event safety), 0026 (held calls), 0027 (specialists) and 0054 (residents). Feeds ADRs 0050 and 0051: the Admetos app's `agents` and `setAgentPaused` ports read and write it.

## Context

An org's agents are scattered. Govern knows the agents it verified (ADR 0011). The agent layer runs specialists and now residents (0027, 0054). Operate, Podium, Scalar and the other products each keep their own agents, some linked to a Govern id and most not. Outside Admetos there are OpenAI, Anthropic and Letta agents, and agents that serve an A2A card. Nobody can answer "what agents does our org have, which are running, what are they costing us this month, and how do I stop that one", and stopping one means finding the product that owns it.

Every product already publishes its records to the bus, and the events app already keeps a graph of `objects` and `links` from accepted events (ADR 0015). An agent is already a universal kind. What is missing is: an agent card rich enough to roll up (status, health, spend), a rule for when two records are the same agent, a way to hold an agent from one place that every source honours, and readers for agents that live on other platforms.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The agent card grows, optionally.** `{is: "agent", title, status?, health?, lastActiveAt?, platform?, owner?, spend?}` (`packages/contracts/src/objects.ts`). `health` is `ok`, `degraded`, `failing` or `unknown`, the source's own judgement. `platform` names where it runs (`AGENT_PLATFORMS`: `admetos`, `openai`, `anthropic`, `letta`, `a2a`, `mcp`, `other`). `spend` is `{period: "YYYY-MM", micros: integer, currency: "credits" | ISO 4217}`. A card without the new fields is still valid. | Extending the existing contract; every product that publishes agents keeps working. |
| 2 | **A source reports only the spend it incurred.** Operate reports what its agents' runs cost, Podium what it metered, the agent layer what the wallet captured. Nobody mirrors a figure from elsewhere. | Then the registry can add up records without counting anything twice. |
| 3 | **Identity is `same_as`, closed transitively.** Records that link `same_as` to each other (directly, or through a Govern URN that published no card) are one agent. The canonical record is Govern's, then the agent layer's, then the smallest URN. Only links between agent records count. Unresolved targets are listed, not invented. | Govern is the identity authority (ADR 0011); products already know which Govern agent theirs is. |
| 4 | **The registry is a read of the graph** (`buildRegistry`, `packages/contracts/src/federation.ts`): pure and order-independent. Per entry: the most restrictive status of its live records, the worst health, the latest activity, this month's spend summed per currency, the governance level, every record and its hold. Served at `GET /v1/agents` by the events app (`apps/events/src/registry.ts`, any token with `events:read` in the caller's org; the Admetos app reads it with the person's token), reading at most 2000 agent records. | No new store of truth: products stay the owners of their agents. |
| 5 | **Holds: one place to pause or stop any record.** `POST /v1/agents/holds {urn, kind: "pause" | "stop", reason}` by an org owner or admin, or by the person the card names as `owner`; never by an app or an agent. `DELETE /v1/agents/holds?urn=` releases a pause; a stop is never released here. Each change is compare-and-set on a per-record `seq` (migration `0009_agent_holds.sql`) and announced on the bus as `com.admetos.events.agent.held` or `.released` (`AGENT_HOLD_TYPES`, subject the record's URN, id `agentHoldNoticeId(org, urn, seq)`), through the outbox, so a retried request publishes once. | The kill switch the app's `setAgentPaused` needs, for any agent, from one place. |
| 6 | **The registry shows the hold at once, and the source enforces it.** A record's effective status is the more restrictive of its source's and its hold's (`effectiveStatus`). `holdPending` is true until the source republishes a card at least as restrictive. A source applies a notice only if its `seq` is above the last one it applied (`holdNoticeApplies`), so reordered and redelivered notices converge. | People see what they asked for immediately, and can see whether the source has caught up. |
| 7 | **Governance is honest about reach.** `governed`: Govern, the agent layer's residents and specialists, whose every call passes the gateway. `honoured`: a source whose installation subscribes to both hold types. `observed`: anything else, external agents included; Admetos shows and sums them and holds them in the registry, but cannot stop them at the source. An entry's level is the best of its records'. | A registry that claimed to stop what it cannot stop would be worse than none. |
| 8 | **Two-way sync rules.** Products are the source of truth for their agents and publish every change (created, updated, deleted). Admetos writes back only holds, only as bus notices a product chose to subscribe to, and never edits a product's agent otherwise. A release resumes an agent only if that hold is what paused it; a pause applied by a person in the product stands, and a person in the product deciding the agent's status clears the registry's hold (the product's word is last for its own agent). | Two writers to one field is a bug; a hold is a request with a sequence, not a write. |
| 9 | **Delete and revoke at the source.** A product removing an agent publishes `agent.deleted` with a `stopped` card; the registry drops it from live records. Revocation stays Accounts' `agent.revoked` and Govern's `agent.deleted` (ADR 0020), which every source already honours. The registry's stop is the strongest hold a source can be asked for; it does not delete anything. | Deletion is the owner's act; the registry stops, it does not destroy. |
| 10 | **External agents are read, never written.** The agent layer reads each platform's own list with a key the org connected (`packages/residents/src/sources.ts`) and publishes one `external_agent` record per agent as its own (`urn:admetos:agents:external_agent:<platform>.<id>`). Protocols as their documentation states them: OpenAI `GET /v1/agents` (beta `OpenAI-Beta: agents=v1`, cursor `after`, `{data, has_more, last_id}`); Anthropic `GET /v1/agents` (beta `managed-agents-2026-04-01`, `{data, next_page}`, `archived_at` meaning stopped); Letta `GET /v1/agents/` (cursor `after`, an array); A2A one agent per card at `/.well-known/agent-card.json`, public https only (the webhook endpoint check). MCP servers reach Admetos through connections and the gateway (ADR 0035), not as agents. A source that fails publishes nothing, and only a complete listing (fewer than 500 agents) may report one deleted. | An outage must never read as every agent deleted; nothing is pushed to a platform we do not govern. |
| 11 | **Typed APIs.** `agentRegistryClient` in `@admetos/sdk/agents` (`list`, `hold`, `release`) and the `RegistryEntry` and `RegistryRecordView` schemas. The app's `Agent` (ADR 0051) maps from an entry: `id` the canonical record's Govern id where there is one, `state` `paused` for paused or stopped, otherwise `working` when the record shows a running turn, else `idle`, and `offline` for an observed agent with no activity this month; `spendMicros` the entry's `credits` or `USD` total for the period. | One shape for every reader. |

## Alternatives

- **A registry table that products write to.** Failure mode: a second copy of every agent, drifting from the product's, and a new write API in every product. The bus already carries the facts.
- **Products call the registry to check holds on each request.** Failure mode: a registry outage stops every agent, and a product's latency depends on Admetos. Notices pushed once, applied locally, keep each product's own fast path.
- **Read products' databases or APIs from Admetos.** Failure mode: every product's schema becomes a contract, and access control is bypassed. Forbidden by the brief and by ADR 0015.
- **Merge identity by name or email.** Failure mode: two agents named "Research" in different products become one, and a hold stops the wrong one. Only explicit `same_as` links merge.
- **Let the registry release a stop.** Failure mode: a stop applied in an incident is undone by a later automation or a mistaken click. A stopped agent is restarted where it lives, by a person.
- **Write back to external platforms (archive an OpenAI agent).** Failure mode: Admetos holding write keys to platforms it does not govern, and a hold that changes someone else's system. External agents are observed.

## Invariants (as tests)

| Invariant | Test |
|---|---|
| The agent card stays backward compatible; spend is integer and periodic | `packages/contracts/test/federation.test.ts` "keeps the agent card backward compatible and refuses a float or a bad period for spend" |
| The more restrictive of source and hold wins | federation "the more restrictive of source and hold wins, both ways" |
| A notice applies only when newer | federation "applies a hold notice only when newer than what was applied" |
| Records naming the same Govern agent are one agent, named by Govern, spend summed once per source | federation "joins records that name the same Govern agent..." |
| A hold stops the whole agent and is pending until the source answers | federation "a hold stops the whole agent, and is pending until its source answers" |
| Only agent records claim identity | federation "ignores identity claimed by a record that is not an agent" |
| The registry is order-independent | federation "is the same whatever order records, links and holds arrive in (property)" |
| Only an admin or the agent's owner holds; holds are announced once and delivered | `apps/events/test/events.test.ts` "lets an org admin hold an agent...", "lets the agent's owner hold it and refuses any other member", "delivers the hold notice to a subscribed source", "names the apps that honour holds by their subscription", "lists every agent record once, grouped by identity, with spend added up" |
| Operate publishes agent cards with spend and `same_as`, and honours holds by seq without overriding a person | Operate `tests/admetos-bus.test.ts` "agents in the registry (Admetos ADR 0055)"; `tests/admetos-inbound.test.ts` "registry holds (Admetos ADR 0055)" |
| Podium does the same, on SQLite and Postgres | Podium `apps/server/src/admetos-access.test.ts` "the Admetos agent registry" |
| External reads: beta headers and paging as documented, SSRF-checked A2A, no deletes from a partial or failed listing | `packages/residents/test/routes-sources.test.ts` "reads OpenAI's list...", "reads Anthropic's and Letta's lists...", "refuses an A2A card on a private address", "publishes a card per agent, the same ids when nothing changed, and deletes only on a complete listing" |

## Security boundary

- Holds are a person's act: an owner or admin, or the agent's named owner. App and agent tokens are refused. Every hold names a closed reason and its author.
- A hold notice is a bus event like any other: signed per subscription, accepted by a product only from `adm://events`, only for its own URNs, and only in the workspace mirroring the event's org.
- Cards carry an agent's name and ids, never instructions, prompts, keys or a person's data. An agent's name leaves a product because it is what the workspace calls a principal (Operate's and Podium's payload rules say so explicitly now).
- External platform keys are the org's connection credentials, held by the agent layer like any connection secret, sealed at rest, and used only to list.

## Solo accounts

A solo account is an org of one: its owner is its admin, so it sees and holds every agent it has with no extra step, and the registry shows the residents and specialists it uses without any setup. Nothing is asked about teams or sharing.

## Product adoption

A product joins the registry with what it already has:

1. **Publish agent cards.** Declare `com.admetos.<app>.agent.created|updated|deleted` (any subset) in `events.publishes`, publish the card on each change with the agent's own URN as subject, and link `same_as` `urn:admetos:govern:agent:<agt_…>` when Govern vouches for it. Add `spend` only for what the product itself metered.
2. **Honour holds.** Subscribe to `com.admetos.events.agent.held` and `.released`, apply a notice only to your own agent named by the subject, only above the last `seq` applied, pause on `pause`, pause and refuse on `stop`, and resume on release only if the hold paused it. Republish the card after applying it, with the notice as `causationid` (ADR 0024).

Wired end to end in this change: **Operate** (`convex/_admetosBus.ts` `agentCard`, `convex/admetosInbound.ts` `applyHold`, manifest) and **Podium** (`apps/server/src/admetos/bus.ts` `publishAgentCard`, `admetos/inbound.ts` `applyRegistryHold`, migration `SCHEMA_V21`, manifest). The agent layer's residents publish cards and honour holds natively (ADR 0054).

## Migration

Additive: the card's new fields are optional, the events app adds one table (`0009_agent_holds.sql`), products add publishes and subscribes to their manifests. A product that never adopts stays `observed` and visible through whatever agent cards it already publishes. Operate's Convex schema gains `agents.admetosHold` and `agents.admetosHoldSeq`; Podium gains `admetos_registry_holds`.

## Owner steps

1. Apply `apps/events/migrations/0009_agent_holds.sql` and deploy the events app.
2. Deploy Operate (`npx convex deploy` for the schema fields, then the app), and run `npx convex run admetosSubscriptions:ensureAll` so installations pick up the two hold subscriptions; orgs approve the updated manifest's subscriptions.
3. Deploy Podium (migration 21 runs on boot); its scheduler creates the new subscriptions.
4. In the agent layer: schedule `syncSource` per connected external platform (OpenAI, Anthropic, Letta, A2A) and store each org's listing key as a connection secret.
5. Point the Admetos app's `agents` and `setAgentPaused` ports at `GET /v1/agents` and `POST /v1/agents/holds` (ADR 0051 table).

## Consequences

- One answer to "what agents do we have and what do they cost", and one kill switch that reaches every source that honours it, with an honest label where it does not.
- The registry can only be as fresh as the sources' events; `holdPending` makes the lag visible instead of hiding it.
- Owed: per-agent scorecards and current focus in the entry (ADRs 0047 to 0049), Scalar and the other products adopting step 1 and 2, and listing external agents' spend where a platform exposes it.
