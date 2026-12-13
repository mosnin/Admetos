# 0067 The Graph and `brief(urn)`

Status: accepted (2026-12-13)

## Context

Every product already describes its own records on the bus: an event's `subject` is the record's URN, `data.object` its card and `data.links` what it relates to (ADR 0015). The bus indexes those into `objects` and `links` in the same batch that stores the event (`apps/events/src/graph.ts`), and the gateway reads one card (`admetos_object`) or one record's links (`admetos_related`) at a time.

That is a graph of records, not yet a graph of things. The same person is a Scalar contact and a Podium member; the same agent is a Govern principal and an Operate assignee. Products say so with `same_as`, but a reader still has to walk it by hand, and an agent arriving at a record needs five or six calls (the card, each direction of links, the cards behind them, what happened lately, what was promised about it) before it can act, spending its context on the walk.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **The Graph is the bus's existing `objects` and `links`, read as nodes.** No new table and no new write: the publish path is unchanged. Migration 0010 adds one index (`objects (orgid, is_kind, event_time)`) for search. | The read model already exists, is derived from the log in the same batch, and already refuses cards about another app's records. A second copy would drift from it. |
| 2 | **A node is the records joined by `same_as`**, in either direction and transitively, at most 32, resolved on read. Its id is the canonical URN: Govern's record, then the agent layer's, then the smallest URN, the same order the agent registry (ADR 0055) names agents by. Its card is the canonical record's, else the newest live one. | Who states `same_as` is the owning product, so the union needs no extra trust. Resolving on read means a link added or dropped changes the node at once with nothing to repair. One naming rule across registry and Graph. |
| 3 | **Three reads, `events:read`, bound to the token's org** (`apps/events/src/node.ts`): a node with its newest 10 events (activity summaries, no payload) and the open claims linked `about` it; its neighbours breadth first to depth 1 to 3, at most 200 nodes and 500 link rows per step, `same_as` collapsed; and search by universal kind, app and title words. Every query names the org; none can take two. | Same scope and visibility as `/v1/activity` and the existing graph reads, so nothing new is exposed. Bounds keep a busy record from making a read unbounded, and a cut says so (`truncated`). |
| 4 | **Nothing beyond a card is stored or returned.** Event summaries are cut out in SQL; titles come from cards, which every member may already see. | A card is the public face of a record by contract; the Graph must not become a second place sensitive text lives. |
| 5 | **`admetos_brief {urn}` is the eighth universal tool at the gateway**, read-only like `admetos_object`. It reads the node and its neighbourhood to depth 2 (at most 60 nodes) with the caller's graph token, and answers the card, the node's other URNs, neighbours with their cards and links, recent events and open claims in one result held under 16,000 characters of JSON. Past that it drops the farthest neighbours first, then the oldest events; the record, its other names and its open claims always stay. | One call puts an agent in context before it works on a record. A fixed ceiling keeps the answer affordable whatever the record's neighbourhood. Claims are what someone is waiting to see graded (ADR 0030), so they are the last thing to drop. |

## Rejected

- **A materialised node table maintained on publish.** Union-find on write needs merges and splits when a `same_as` is stated or a record deleted, in the publish batch, for a read that is cheap to do on demand at these bounds.
- **Following `same_as` across orgs.** A URN in another org is a different record (ADR 0015); consent publishes facts, it does not join identities.
- **A brief that summarises with a model.** The Graph answers with what products said, verbatim and bounded; a summary would add text nobody published and a vendor on the read path.
