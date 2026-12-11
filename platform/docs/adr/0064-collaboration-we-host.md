# 0064 Collaboration we host: rooms, Yjs storage, comments and an inbox

Status: accepted (2026-12-11). Builds on ADR 0007 (realtime behind a port) and ADR 0042 (teams). It is the document layer under ADR 0043's rooms: ADR 0043's floor, focus and Govern leases are still to build and sit on top of this.

## Context

Products that put several people and agents on one thing (Operate's pages, Pipes' workflows, Podium's notes) each need the same pieces: who is here, a shared document that merges concurrent edits, comments with mentions, an inbox, and history. Liveblocks sells exactly that set. Buying it would put a hosted vendor between every product and its documents, price by monthly active rooms, and keep a second permission model beside Admetos workspaces. Every piece has a well-understood open implementation: Yjs for conflict-free data, the realtime port we already run for fan-out, Workers and D1 for storage.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **`@admetos/collab` is the one collaboration package.** Rooms, presence, broadcast, shared storage on Yjs, comments and threads with mentions, a notifications inbox, room webhooks on the bus, version history, and React hooks with unstyled components. | One implementation every product shares instead of four partial ones. |
| 2 | **A room belongs to one workspace.** Its id is unique inside the org; every check refuses another org first, whatever the room says. Access is four levels (none, read, comment, write) from the room's default, the caller's teams, explicit grants, and owner or admin. Agents are capped by the room's `agentCeiling`, comment by default: an agent edits a document only where a person raised it. A room you cannot read answers 404. | The same org boundary as everything else (ADR 0002); teams are ADR 0042's; existence is information. |
| 3 | **The principal comes from a verified Admetos token**, never from the client. On Cloudflare the public Worker verifies and passes it to the room's Durable Object in an internal header, removing any copy the client sent. | No second identity system. |
| 4 | **Yjs is the storage model.** The server is the authority for a room: it applies updates, stores them (compacting every 200), and fans them out. Clients resync by state vector, so edits made offline merge on reconnect. | Yjs is MIT, mature, and every editor binding (Tiptap, Lexical, CodeMirror, BlockNote) speaks it, so we write no editor integration. |
| 5 | **The collab channel carries operations.** ADR 0007 says realtime carries notifications only; `org:<org>:collab:<room>` is the one exception, because a document round trip per keystroke would be useless. The store is still the truth: each update carries the room's sequence, and a gap, or an update too large to inline (over 48 KB), makes the client resync. Presence never touches the store or the bus. | Live typing needs the bytes; correctness never depends on the channel. |
| 6 | **Persistence is a port** (`CollabStore`) with a memory adapter and a D1 adapter; on Workers, one Durable Object per room hosts the server so a room's writes run one at a time. | Same pattern as `@admetos/residents`; offline tests run both adapters through one contract. |
| 7 | **Room webhooks are bus events** (`com.admetos.collab.<entity>.<verb>`, source `adm://collab`), ids only: never document content, comment text or presence. A failed publish never fails the write. Storage updates are published at most once a minute per room (idempotency key). | Products already subscribe to the bus; it already signs and retries (ADR 0060). |
| 8 | **Restoring a version is a new edit.** History keeps both, and restoring again undoes it. | Rewinding would drop other people's later work silently. |
| 9 | **Mentions use the `@[Name](id)` token** other products already use; a mention of someone who cannot read the room notifies no one. Inbox items in rooms the reader lost access to are hidden. | One grammar; no notification leaks a room. |

## Amendment 1 (2026-12-11): the dashboard goes live, and held calls reach the inbox

| # | Decision | Reason |
|---|---|---|
| 10 | **Each principal has an inbox channel** (`org:<org>:collab:inbox:<hex id>`) that only ever says "your inbox changed"; a subscribe-only token for it is the caller's own (`POST /v1/inbox/token`). | A count that moves the moment someone mentions you, without putting a notification on a channel. |
| 11 | **The dashboard trusts the store, not the stream.** It opens the room and inbox feeds, resyncs in full on every open, reconnects with backoff, and polls when the feed is unavailable. | A dropped or partial stream costs a refetch, never a wrong screen. |
| 12 | **Held calls notify whoever may decide them, through Accounts.** The bus hands Govern's `call_approval.*` events to Accounts (`ApprovalNotices`), which knows roles and teams and writes idempotent `$approval.requested` notices through `CollabService`; a decision, lapse or escalation settles them. | Govern's events name no approvers; Accounts is where who may decide is known, and collab stays free of membership. |

## Not built, and why

Hosted AI copilots (agents are principals and join rooms through the same API), DevTools browser extension (the `inspect` route returns the same data), notification emails (Messaging owns delivery), attachments (Drive owns files), Zustand and Redux bindings, a Python SDK, and editor packages (any Yjs binding works on `client.doc`). See `specs/collab.md`.

## Invariants (tests)

- Two clients editing while offline converge on reconnect, for 20 random interleavings (`collab.test.ts`).
- Another org never sees a room; a reader without access gets 404; writes below `write` are refused.
- Events carry no comment text.
- The D1 adapter passes the same store contract as memory, through `node:sqlite` offline.

## Owner steps

Create the D1 database and run `migrations/0001_collab.sql`, bind `COLLAB_ROOM`, set `ABLY_API_KEY` and `EVENTS_TOKEN` through Doppler. Until then rooms run on the memory adapter. Deploy collab before Accounts and Accounts before the bus, so the `COLLAB` binding (Accounts) and `APPROVAL_NOTICES` binding (events) resolve; the live feed needs `ABLY_API_KEY` on collab and `REALTIME_FEED = "ably"` on the dashboard Worker.
