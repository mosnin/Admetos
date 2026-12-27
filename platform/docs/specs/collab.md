# Collaboration spec

Package: `@admetos/collab` (`packages/collab`). Decision: ADR 0064.

## Global MCP

The [MCP product](../../apps/collab/src/mcp.ts) uses a reviewed client, `urn:admetos:app:collab` and a signed product permit on `POST /mcp`. The dashboard RPC entrypoint and REST audience remain separate. [Three tools](mcp-products.md#collab) are available for people and explicitly admitted agents. `collab:read` covers current room threads and comments. `collab:inbox` independently covers the caller's recent discussion notifications. Recheck the enclosing room or Drive file for each read. Treat discussion content as untrusted. A list must never create a room, advance a read marker, mint a realtime token or expose a document snapshot.

Apply [migration 0002](../../packages/collab/migrations/0002_mcp_discussions.sql) and the [Worker migrations](../../apps/collab/wrangler.toml) before enabling the route. Review [connection permissions](mcp-permissions.md) and test access loss with Drive reachable and unavailable.

## Pieces

| Piece | Where |
|---|---|
| Rooms, access, channel and URN names | `src/rooms.ts` |
| Wire protocol (client messages, fan-out, replies) | `src/protocol.ts` |
| Room authority: presence, broadcast, Yjs document, threads, inbox, versions, bus events | `src/server.ts` |
| Persistence port and memory adapter | `src/store.ts` |
| Client: `RoomClient`, memory and HTTP connections | `src/client.ts` |
| REST handler | `src/http.ts` |
| D1 store, Durable Object per room, public Worker | `src/cloudflare.ts`, `migrations/0001_collab.sql`, `wrangler.example.toml` |
| React hooks and unstyled components | `src/react.tsx` |

## Access

`accessFor(principal, room)`: another org gets `none`; owners and admins `write`; an explicit grant wins; otherwise the best of the room default and the caller's teams; agents are capped by `agentCeiling` (default `comment`). Levels include the ones below: `read` (document, presence, threads), `comment` (threads, comments, reactions, resolve), `write` (document, versions). Room settings change only by the room's creator or an owner or admin. A room you cannot read is 404.

## Live path

1. The client asks `POST /v1/rooms/:room/token` for a subscribe-only token on `org:<org>:collab:<room>` and opens the feed (Ably SSE by default). `POST /v1/inbox/token` does the same for the caller's own inbox channel, `org:<org>:collab:inbox:<hex of their id>`, on which every notification they get, read or settle is announced as `{t: "inbox"}` (a nudge, never the notification).
2. `join` returns everyone present; `sync` sends the client's state vector and returns what it lacks plus the room's state vector; the client sends back whatever the room lacks (offline edits).
3. Each local edit is one `update`; the room stores it, bumps `seq`, and fans it out. A client that sees a gap, or an update announced without bytes (over 48 KB), syncs again.
4. Presence is sent on change and every 20 s; the room forgets it after 60 s. Broadcast events are fan-out only.

## File rooms

A Drive file's discussion and presence (ADR 0073). The room id comes from the file id (`fileRoomId`, `fileIdOfRoom` in `@admetos/collab/files`, which a browser bundle can import); ids of that shape are reserved and nobody creates one. The room is made the first time someone who may read the file opens it.

Access is Drive's: collab asks `DriveStore.roomAccess` (its `DRIVE` binding, through `driveFileRooms`) with the caller as themselves, on every join and every write, and reuses the answer for reads for at most 10 seconds. Reading the file gives `comment` on the room; a trashed file gives `read`; nothing gives `write`, so the room has no document or versions. A file the caller cannot read, or any file room without the binding, is a missing room. The room's settings cannot be changed and it cannot be deleted. A mention reaches only whoever Drive lets read the file.

A thread's `anchor` is `version:<ver_id>` or `version:<ver_id>/page:<n>` (`fileAnchor`), and must name one of the file's versions; later versions leave it where it is. The room's events carry the file's URN as `subject`.

## Bus events

`com.admetos.collab.room.{created,updated,deleted,entered,left}`, `storage.updated` (one per room per minute), `thread.{created,resolved,reopened,deleted}`, `comment.{created,edited,deleted}`, `notification.created`, `version.{created,restored}`. Subject is the room URN (`urn:admetos:collab:room:<org>.<room>`) or the thread URN. Data holds ids and counts only.

## Addressing an agent

A comment that mentions an agent the room lets in (`@[Name](agt_…)` or `res_…`) carries `data.links` entries `{rel: "mentions", urn, is: "agent"}` on its `comment.created` (or `comment.edited`, when an edit adds the mention), the same path every product uses to address an agent (ADR 0054 decision 5). `principalUrn` names the agent: a Govern agent as `urn:admetos:govern:agent:<id>`, a resident by `residentUrn`. The residents host wakes a resident on either its own URN or the Govern agent it is. Mentions of people and of principals the room refuses carry no link. Mention helpers that need no other code live in `@admetos/collab/mentions`, so a browser bundle can use them without the service.

## In the dashboard

`apps/web` reaches collab through one port (`src/client/collab.ts`): presence on the approval, work item, agent and Drive file sheets, a discussion on each (threads, mentions of people and agents, reactions, resolve), and the inbox behind the header bell, which adds approvals that wait on the person. Production calls `/api/collab/v1/...` on the app's Worker, which runs the route as the signed-in person over the `COLLAB` service binding (`CollabService` in `apps/collab`); without the binding the Worker answers 501 and the app draws nothing collaborative. Previews and tests run the real service in memory (`src/client/collab-memory.ts`).

The dashboard opens the live feed (`src/client/collab-live.ts`) for every open sheet and for the inbox: `POST /api/collab/live` with `{room}` or `{inbox: true}` has collab mint the token as the person and answers an SSE URL for that one channel, or `{url: null}` when realtime is off (`REALTIME_FEED` is not `ably`, or collab has no `ABLY_API_KEY`). One stream per room is shared by presence and the discussion. Presence and `left` messages move the avatar stack at once; `threads` refetches the discussion; `inbox` refetches the bell's count. Messages are nudges and presence hints: every open, first or after a drop, is followed by a full resync (a join for presence, a refetch of threads and inbox), and nothing is drawn from the stream alone. A drop reconnects after 1, 2, 4, 8, 16, then every 30 seconds, with a fresh token. While the feed is down or unavailable the dashboard polls as it did before it had one: presence every 15 seconds (it does so live too, to stay present), the discussion every 15, the inbox every 30. A comment that arrives while a discussion is open rises in; under reduced motion it only fades.

## Approval notifications

Govern's `call_approval.*` events name no approvers, only a team when one must decide (ADR 0026, 0044). Accounts knows who may decide, so it turns the events into `$approval.requested` notifications:

1. The bus's fan-out of an event of type `com.admetos.govern.call_approval.*` published by Govern (`publisher_app = govern`; anyone else's is ignored) queues one `approval` message, retried on its own, that hands the event to Accounts' `ApprovalNotices` entrypoint (events' `APPROVAL_NOTICES` binding).
2. Accounts (`src/approval-notices.ts`) works out the people and calls collab's `CollabService.notify` (Accounts' `COLLAB` binding): for `requested`, the members of `approverTeam` when it names a team of this workspace (an unknown or malformed team names nobody), otherwise the owners and admins; never the requester. The notice id is `nt_<handle>_<person>`, so a redelivered event notifies no one twice. Its data is the card Govern published: `{kind: "approval", ref: <handle>, title}`.
3. `escalated` asks the owners and admins and withdraws everyone else's notice. `decided` and `executed` settle every notice for the call (`CollabService.settle`): marked read, `data.state` is `approved`, `denied`, `expired` or `withdrawn`. The inbox then shows the request as closed with that word instead of asking.

Without either binding nothing is notified, and the dashboard still lists approvals waiting on the person from Govern's own queue.

## Liveblocks parity

Liveblocks' site could not be fetched from the build session, so this list is from its published product and package set (presence, broadcast, Storage, Yjs, Comments, Notifications, AI Copilots, text editors, REST and Node SDK, webhooks, DevTools).

| Liveblocks capability | Status | Notes |
|---|---|---|
| Rooms, room metadata, room ids from URL params | Built | Org-scoped ids, metadata up to 32 keys |
| Organizations / tenants | Built | The Admetos workspace is the tenant |
| Room permissions (default, groups, users) | Built | Default, teams, principals, agent ceiling; read / comment / write |
| ID-token and access-token auth | Built | Admetos tokens; subscribe-only realtime tokens per room |
| Presence, others, self | Built | `useOthers`, `useMyPresence`, TTL expiry |
| Broadcast events | Built | `useBroadcastEvent`, `useEventListener` |
| Storage (LiveObject, LiveList, LiveMap) | Built | Yjs `Y.Map`, `Y.Array`, `Y.Text`; `useStorage(selector)` |
| Yjs provider | Built | `RoomClient.doc` is a `Y.Doc` synced with the room |
| Conflict-free merging and offline edits | Built | State-vector resync both ways; tested with random interleavings |
| Undo / redo | Built | `client.undoManager(types)` (Yjs `UndoManager`, local edits only) |
| Text editor packages (Tiptap, Lexical, BlockNote) | Not built | Any Yjs binding works on `client.doc`; version restore handles XML fragments |
| Comments, threads, replies | Built | Anchors, metadata, edit, tombstone delete |
| Mentions | Built | `@[Name](id)`; only people who can read the room are notified |
| Reactions | Built | Per comment |
| Resolve threads | Built | Filter by resolved |
| Thread subscriptions | Built | Writing or being mentioned subscribes; unsubscribing sticks |
| Attachments on comments | Not built | Files belong to Drive (ADR 0053); link them in the body |
| Comments on a file | Built | A Drive file's room, access from Drive (ADR 0073) |
| Notifications inbox, unread count, mark read | Built | One item per thread per recipient, hidden when access goes |
| Custom notifications | Built | `triggerNotification` with `$kind`; an `id` makes it idempotent; `settleNotification` closes one |
| Notification emails | Not built | Messaging (`apps/messaging`) delivers; it can subscribe to `collab.notification.created` |
| Webhooks | Built | Bus events, signed and retried by the bus |
| REST API | Built | `src/http.ts` routes |
| Node SDK | Built | `CollabServer` and `httpConnection` |
| React hooks | Built | `src/react.tsx` |
| Pre-built UI components | Built, unstyled | `Thread`, `Comment`, `Composer`, `InboxList`; products draw them |
| Version history | Built | Snapshots, read back as JSON, restore as a new edit |
| DevTools | Partly | `GET /v1/rooms/:room/inspect` (presence, sequence, document); no browser extension |
| Local dev server | Built | The memory adapters run everything in process |
| AI Copilots (hosted chat, knowledge, tools) | Not built | Agents are Admetos principals; they join rooms through the same API under the agent ceiling and ADR 0043's leases |
| Zustand, Redux, React Flow bindings | Not built | No product here uses them for shared state |
| Python SDK | Not built | No Python product consumes rooms |
| Monthly active rooms, limits dashboard | Not built | Usage would go through Billing meters when a product needs it |

## Operations

The deployable Worker is `apps/collab`: the public REST routes for person and agent tokens (audience `urn:admetos:collab`) and the `CollabService` entrypoint for bound Workers. Apply all SQL in `packages/collab/migrations`. Durable Object class `CollabRoom`. Env: `COLLAB_DB`, `COLLAB_ROOM`, optional `ABLY_API_KEY`, `EVENTS_URL`, `EVENTS_TOKEN`, and the `DRIVE` service binding for file rooms. Without Ably the room still works by request; clients poll `sync`.
