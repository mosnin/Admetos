# 0043 Rooms: several people and agents in one live session, across products

Status: proposed (2026-12-08). The attribution it rests on is built: a person's teams reach Govern on every gateway call (decision 6). The room itself is designed here and not built.

## Context

Admetos agents already act in a workspace, through the gateway, under Govern's policy, and every product publishes what happened to the bus with an actor and a URN. What is missing is the live part: several people and several agents working on one thing at the same moment. Today that happens in a product that has a room (a Podium call, an Operate task thread), and it stops at that product's edge. A decision reached on a Podium call becomes an Operate task with a `from` link, but the session does not follow: the people, the agents, who had the floor and what was in flight are gone.

Prior art, and what it lacks:

- **Buzz** (github.com/block/buzz) is a room where people and agents are equal members, every message is an event signed with the member's key, and a harness runs agents with one prompt in flight per channel, so two agents never talk over each other. Membership of the room is the only check. It has no notion of a turn granted by policy, no delegation, and the room is the whole world: nothing follows the work out of it.
- **ChatGPT group chats** (OpenAI, November 2025, sources in ADR 0042) put up to 20 people and the model in one conversation and let the model judge when to speak. There is one model, one product, and no record of who authorised what beyond the transcript.
- **Podium's floor manager** (`packages/floor`) is the closest: one floor, a lease granted to one speaker at a time, scorers that pick who goes next, barge-in. It lives inside Podium's calls.

The order of magnitude beyond these: a room that is a platform object, not a product feature. It follows the work through URNs across products, its turn-taking is a lease policy can refuse, and every act in it is attributable to a principal chain that Govern and claims (ADR 0030) already understand.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A room is a platform object** with a URN, `urn:admetos:rooms:room:<id>`, owned by a small rooms service beside the bus. It has members (people and agents of one workspace, or a team of it), a focus (the URN of the work it is about), and a floor. It is opened by any product, by naming the focus. | A room that belongs to one product cannot follow the work. A room that names a URN can be found from any product that shows that URN. |
| 2 | **The room follows its focus.** When the focus moves (a Podium action item becomes an Operate task, linked `from`), the room re-points to the new URN, keeping members, floor and history. Products find a room by its focus (`GET /v1/rooms?focus=<urn>`). Events about the room carry `subjectseq` (the existing per-subject ordering) so a product that renders it converges. | The shared URNs and `from` links already say where work went. The room rides on them instead of a second graph. |
| 3 | **One floor per room, granted as a lease.** Speaking or acting in the room's live channel takes the floor: a lease with a holder, a deadline and a reason, granted by the room (Podium's FloorManager is the reference implementation and is reused, not copied). An agent asks; a person takes it (a person can always barge in, which ends the agent's lease). Only one agent lease at a time; people can overlap. A lease is compare-and-set on the room's floor version, so two grants never both stand. | Buzz's "one prompt in flight" is the right instinct; a lease makes it explicit, bounded in time, and something a policy can refuse. |
| 4 | **Policy decides agent leases.** Before granting an agent the floor, the room asks Govern with the agent's principal chain and the room's team (ADR 0044's principal carries `teams`). Govern can refuse, or attach an obligation (a person in the team must hand over the floor). People are never asked about. | Turn-taking is where an agent starts acting in front of people. That is a policy moment, not only a scheduling one. |
| 5 | **Presence is the realtime port's**, not a new store: who is in the room, who holds the floor, typing, through the existing realtime adapter (`specs/realtime.md`). Presence is never written to the event log. Only durable facts are: joined, left, floor granted, floor ended, handed off. | Presence changes many times a second and is worthless a minute later. The log keeps what someone may need to audit. |
| 6 | **Every act is attributable to a principal chain, and that chain reaches Govern.** A person's teams are on their token and, since this ADR, on the policy principal the gateway sends Govern (`PolicyPrincipal.teams`, built). An agent acting for a person carries the `act` chain (ADR 0042 decision 8). Claims (ADR 0030) record the same chain. Signing: room events are bus events, signed in transit by the bus's HMAC per subscription and attributed by the envelope's actor; a member key per person (Buzz's model) is not added. | One attribution model across the gateway, the bus and claims. A second signature scheme for one feature would be a second thing to verify and rotate. |
| 7 | **Handoff is a floor transfer with a note.** The holder hands the floor to a named member with a one-line note; the room records `room.handed_off` (from, to, focus). Handoff to an agent goes through decision 4. | The moment work changes hands is the moment it is most often lost. |
| 8 | **A solo room is no room.** One person and their agents in their personal workspace need no floor and no presence; products keep doing what they do. A room appears only when a second principal joins something live. | Solo accounts pay nothing for multiplayer. |

## Rejected

- **Rooms inside each product.** That is today: each product's room ends at its edge, and the floor in one product does not stop an agent talking in another.
- **Per-member signing keys (Buzz).** Strong for a peer-to-peer room with no issuer. Admetos has an issuer and a bus that already sign and attribute; member keys would add key distribution and rotation without adding a party who could be trusted more.
- **Letting the model decide when to speak (ChatGPT group chats).** Fine for one assistant. With several agents from several vendors it produces talk-over, and it leaves no grant to audit.
- **Presence on the bus.** It would drown the log and every subscriber.

## Invariants (as tests, for when it is built)

- Two concurrent agent floor requests: exactly one lease stands (compare-and-set on the floor version, fast-check over interleavings).
- A person's barge-in ends any agent lease, and the agent's next act in the room is refused until a new grant.
- A Govern refusal grants nothing; Govern unreachable grants nothing (fail closed, as the gateway does).
- A room re-pointed from a Podium URN to an Operate URN is found from both, and its events converge in `subjectseq` order.
- A personal workspace never creates a room for one person.
- Built now: `apps/mcp/test/gateway.test.ts` checks a person's teams reach the decision point from their token, and an agent token carries none.

## Migration path

Nothing to migrate: rooms are new. Podium's calls become the first rooms (its FloorManager behind the room's floor), then Operate's task threads. Products that never open a room are unaffected.

## Security boundary

Membership of the room is a subset of the workspace (or a team of it); the rooms service checks the caller's token org and teams on every request. Agent leases are Govern's decision; a person's never are. No room content is written to events beyond ids, the focus URN and the one-line handoff note, which the person writes and sees published.

## Product adoption

Through existing pieces: URNs and `from` links for the focus, `subjectseq` for ordering, the realtime port for presence, the gateway's policy principal for attribution, and a manifest `events.subscribes` entry for `com.admetos.rooms.*` when a product wants to render rooms.

## Owner steps

None now. When built: a rooms service deployment, its Durable Object binding, and a manifest registration for it as a platform app.

## Open risks

- Cross-vendor agents may ignore a refused lease and act through a product's own API. The lease is enforced only where the gateway sits; products must refuse room acts without a lease.
- A room that follows its focus across products can surprise a person who joined a Podium call and finds the room in Operate. The re-point must be visible in both.
