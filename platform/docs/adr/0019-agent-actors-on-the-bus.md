# 0019 Agent actors on the bus: the app attaches the agent's token

Status: accepted (2026-12-07)

## Context

An agent acts in a product with its agent token (ADR 0011). The product's backend reports what happened on the bus with its machine token (ADR 0010), and a machine token could only publish as `actortype: system`, `actorid` = the app. So every product that wanted to say "agent X did this" put the agent in `data.actor`, which the bus could not check: any product could name any agent, and subscribers had to trust each publisher's word. Govern, the console's activity and the shared graph could not tell an agent's action from the product's own.

The bus already enforces that the actor is the token's principal (ADR 0003, `specs/events.md` "Actor"). What was missing was a way for a product to carry the agent's own proof to the bus.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The product attaches the agent token it received, unchanged, in a request header** (`admetos-agent-token`, `AGENT_TOKEN_HEADER`), on `POST /v1/events` with its machine token. | The agent token is signed by Accounts and names the agent, the org and the app it was minted for: it is the only thing a product holds that proves the agent was there. Nothing new is minted, signed or stored. |
| 2 | **A header, not an envelope extension.** | An extension would put a bearer token into the append-only log, into every webhook and into realtime. A header is read for one request and dropped. The envelope keeps its shape and the stored `actorid` is the bare agent id. |
| 3 | **The bus verifies the token offline** with the issuer's JWKS it already fetches for bus tokens (`verifyAgentToken`): signature, `iss`, `typ: at+jwt`, agent shape, lifetime at most 5 minutes, expiry with 30 seconds of skew. | Same checks every app makes; no call to Accounts on the publish path, no new service binding. |
| 4 | **Audience is the publishing app's own** (`urn:admetos:app:<app>`, the machine token's `app`); org is the machine token's org and every agent event's org. | A product can only vouch for an agent that called that product, in that workspace. An agent token for another app, the bus or the gateway proves nothing about this one. No agent events under a consent grant: the agent's token names one workspace. |
| 5 | **`actorid` must equal the token's agent id**, read from `sub` with `agentIdFromSubject` in `@admetos/contracts`, the one helper for the `agent:` prefix. | The bus sets the actor from the token by refusing every other value; the envelope stays a complete record. One parser means the prefix cannot be read two ways. |
| 6 | **Refuse, never downgrade.** A bad token is 401; another workspace or another agent is 403; the header on a person's or delegated token, or with no agent event, is 400; no verifier configured is 503. The whole batch is refused and nothing is stored. | A silent fall back to `system` would turn a forged claim into a quiet success and teach products that the check is optional. |
| 7 | **One agent per request.** | One header, one proof. A product reporting several agents publishes once per agent. |
| 8 | **`@admetos/sdk`: `publish(events, { agentToken })`.** | Products adopt it by passing what they already hold. |

## Consequences

- A subscriber can trust `actortype: agent` from any publisher: it came from a delegated person token, an agent principal, or a machine token with the agent's own token attached.
- The token only lives 5 minutes, so a product must publish while it is valid. Work that runs later (a queued job, an outbox retry after the window) publishes as `system` and names the agent in `data`, as before, and the bus refuses rather than accepting a stale proof.
- The proof is that the agent presented this token to this app in that window. It does not prove which action within the window the agent took; the product remains accountable for that, as it is for everything it publishes.
- The bus sees agent tokens for apps. It is a first-party platform service and never sends them anywhere; they are not logged. A product still never hands an agent token to anyone else.
- Accounts strips the prefix by hand in its MCP code (`apps/accounts/src/mcp.ts`); moving it onto `agentIdFromSubject` is a follow-up in that app.

Specs: `specs/events.md` ("Actor"), `specs/tokens.md` ("Agent tokens").
