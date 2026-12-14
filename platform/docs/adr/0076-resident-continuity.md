# 0076 Resident continuity: memory in Stored and a home conversation

Status: accepted (2026-12-14). Amends ADR 0054 (residents) and builds on ADR 0071 (coalesced wakes and asking a person), ADR 0040 (taint), ADR 0026 (held calls), ADR 0037 and 0066 (Messaging and its routing) and ADR 0075 (scrubbing what agents send). Adds the wake kind `message` and the host tools `recall_memory`, `save_memory` and `reply`. No new event types.

## Context

A resident (ADR 0054) forgets everything a turn learned except its short scratch notes (`remember`), and a person cannot simply talk to it: ADR 0054 left `chat` and `send` owed. Two pieces of the platform already do most of the work. Stored (the `stored` app) is the ecosystem's memory, reached as an app through the gateway like any other, so policy, taint, budgets and held calls already apply to it. Messaging already routes a person's message on Slack, iMessage, SMS and the rest to an agent (`@Name`, the thread owner or the person's route), keeps an inbox per destination, publishes `message.received` with ids only, and sends with consent, limits, quiet hours and scrubbing. ADR 0071 already lets the agent layer use Messaging with its machine token for a resident's questions.

So continuity is wiring, not a new store or a new channel: residents call Stored through the gateway, and their home conversation is Messaging's inbox and send path for their own agent principal.

## Decision

| # | Decision | Why |
|---|---|---|
| 1 | **Memory is Stored, through the gateway, opted in per host.** `HostDeps.stored` turns it on once Stored is installed in the org. The resident's tools gain `recall_memory` (Stored `memory.recall`: any storehouse Stored lets it read, at most 10 results, a query of at most 500 characters) and `save_memory` (Stored `memory.save`, always `storehouse: "self"`, at most 2000 characters, a type from Stored's four, at most 8 `urn:admetos:` subjects). They are called as the federated names `stored_memory.recall` and `stored_memory.save` (`RESIDENT_STORED_TOOLS`), through the effect ledger like any tool call. Nothing destructive (delete, clear, discard) is offered; a definition's `tools` that leaves the Stored tools out turns memory off. | One memory for people's agents and residents, governed where every other call is. A resident adds to its own storehouse and never removes anything. |
| 2 | **Saving is allowed under `propose`.** It writes only the resident's own storehouse, like `remember`; the gateway still checks it as the write it is. | A resident that only proposes still needs to learn. |
| 3 | **A turn recalls once at its start.** When the turn's wakes are about records (their subject URNs and titles) or people wrote to it, the host makes one `stored_memory.recall` call (limit 5, the answer cut to 4000 characters) and gives it to the model as data. It is not counted against `toolCallsPerTurn` and not written to the ledger, since it changes nothing. A schedule or an answer wake with no message alone recalls nothing. | The resident starts each turn knowing what it knew, without spending its tool budget on remembering to remember. |
| 4 | **Recalled memory is untrusted.** When a recall returns memories (at turn start or from `recall_memory`), the turn is labelled with `stored/memory.recall` (ADR 0040 decision 13 as ADR 0071 shaped it), so the gateway holds its writes for the window; an empty answer labels nothing. The gateway labels the principal on its own as well, since Stored's tools are not declared trusted. | Memory can hold anything anyone wrote, including text written to steer an agent. |
| 5 | **Without Stored a resident works as before.** Stored refused, not installed, unreachable or indeterminate: the turn-start recall is dropped, memory is off for that turn, and the turn runs. A refused `recall_memory` or `save_memory` is a refused call the model is told about. | The turn never fails because memory did. |
| 6 | **The home conversation is Messaging, for the resident's own principal.** A person messages the resident on a handle they connected, as they would any agent: `@Name`, a thread it started, or their route to it. The agent layer reads and answers with its machine token (`app` agents, scope `messaging:send`, as ADR 0071's questions) through `/v1/agents/:agent/{inbox,inbox/ack,messages}`, never through the gateway: Messaging's `send` tool is `external` and the conversation itself is untrusted input, so through the gateway every reply would be held. Messaging still applies consent, limits, quiet hours and scrubbing to the reply, as `agent:<id>`. | People talk to their resident where they already talk, and the reply goes out on the path every agent message takes. |
| 7 | **A message is a wake of kind `message`.** Only Messaging's own `message.received` (source `adm://messaging`, system actor `messaging`) whose destination is the resident's agent and whose person it hears, keyed on the message id, so a redelivery is one wake. A person-owned resident hears only its owner; an org's resident hears any member. Messages from anyone else are read and acknowledged unanswered. | The event says who wrote; the text stays in Messaging until the resident reads it. |
| 8 | **A burst is one turn.** When everything waiting is messages, the turn waits 3 seconds from the first of them, then reads the inbox once (at most 20), so several quick messages are one turn and one answer. Any other wake runs at once and takes the messages with it. | People type in bursts. |
| 9 | **Messages are acknowledged when the turn ends**, unless the turn gives its wakes back (ADR 0071 decision 3), in which case the retry reads them again. A turn that reads nothing new (an earlier turn already read them) rests. | Read once, answered once. |
| 10 | **The person's words are untrusted.** A turn that read home messages is labelled `messaging/inbox`, this turn and the next, as an answer to a question is. | A message can carry someone else's text pasted in. |
| 11 | **`reply` answers.** It goes to a person who wrote this turn (the last one by default), as a reply to their last message, at most 1600 characters, scrubbed of the host's own token and every credential shape before it leaves (Messaging scrubs again, ADR 0075). It is allowed under `propose`, since answering the person who asked is the point. If the turn ends with text and no reply, that text is the reply. The idempotency key is `home:<effect key>`, so a retry sends once; an indeterminate send is never sent again, and a clear refusal is told to the model. | One answer per burst, never two, never a leaked secret. |
| 12 | **The resident introduces itself.** On activation and on a rename, the host tells Messaging the resident's name (`PUT /v1/agents/:agent`), so `@Name` reaches it before its first message. Best effort. | A person can address a resident they just made. |

## Alternatives

- **Memory in the residents store.** A second memory nobody else can read, outside policy and taint. Stored is the memory.
- **Calling Messaging's `send` through the gateway.** Every reply would be held under the taint the conversation itself causes. The ask (ADR 0071) already showed the agent layer's own token is the right path, with Messaging enforcing consent.
- **Recall on every tool call, or only when the model asks.** The first spends budget for nothing; the second forgets to ask. One bounded recall at the start, and a tool for more.
- **A conversation page in the Admetos app.** There is no resident page to put it on. Owed below.

## Invariants (as tests)

- Turn-start recall happens once, is labelled, is not a tool call, and degrades on refusal, an unreachable Stored and an indeterminate call; memory is off without `stored` and when the definition narrows it away; no recall without cues; an empty answer labels nothing; `save_memory` writes only `self`, bounded, under `propose`; `recall_memory` is bounded at 10; nothing destructive is ever called (`packages/residents/test/continuity.test.ts`).
- A burst settles into one turn with one read, one scrubbed reply and one acknowledgement; closing text becomes the reply under `propose`; the turn and the next are labelled `messaging/inbox`; a person resident hears only its owner and an org resident its members; forged events and other agents' messages are ignored; without a home port there is no message wake; an indeterminate reply is never resent; a refusal is told to the model; a turn given back reads again and acknowledges once; the resident introduces itself on activation and rename; a pending settle survives an update (same file).
- Messaging publishes ids only for a burst, reads and acknowledges a resident's inbox, sends a reply once per key, scrubbed, refuses a person who has not allowed the agent, routes `@Name` after an introduction, and refuses an agent's own token, another product, a wrong scope and a body naming another agent (`apps/messaging/test/home.test.ts`).
- `turnRecallQuery`, `recalledCount`, `homeHears` and `HomeReplyRequest` hold their bounds (`packages/contracts/test/continuity.test.ts`).

## Migration

Additive. `WAKE_KINDS` gains `message`; `PendingWake.input.person` and `TurnRecord.home` are optional. No messaging migration: the routes read and write the existing inbox and send tables. A host without `stored` or `home` behaves exactly as before.

## Owner steps

1. Install Stored in the orgs whose residents should remember, and pass `stored: true` to the host in the agent layer's Worker.
2. Deploy `apps/messaging` (the `/v1/agents/:agent` routes).
3. With the agent layer's machine client already holding `messaging:send` (ADR 0071 step 2), subscribe it to `com.admetos.messaging.message.received` and pass `messagingHome({ url, token })` as the host's `home`.

## Consequences

- A resident learns across turns and answers people on the channels they already use, and both are governed where the rest of the platform is.
- Every turn with cues spends one Stored read before the model runs.
- Still owed: a conversation page in the Admetos app; a turn that crashes after reading home messages leaves them unread until the next wake for that resident; a turn that rests before reading (paused, out of budget) leaves its messages unread until it runs again.
