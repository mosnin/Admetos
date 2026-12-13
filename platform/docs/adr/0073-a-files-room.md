# 0073 A file's room: comments and presence on Drive files

Status: accepted (2026-12-13). Builds on ADR 0053 (Drive) and ADR 0064 (collab). Adds one kind of room to collab and one read to Drive's service binding; no new service, store, channel or event type.

## Context

Drive (ADR 0053) stores files with folders, sharing, versions and the trash. What it lacks next to Google Drive is the conversation on a file: comments people and agents leave on it, and seeing who else has it open. Collab (ADR 0064) already has every piece of that for any record: rooms, presence with a TTL, threads with anchors, mentions that reach agents, an inbox, live fan-out and room events on the bus. The dashboard already draws a record's presence and discussion from collab (`PresenceStack`, `Discussion`) on approvals, work items and agents.

The one thing collab's rooms do not have is the right access model for a file. A room's access comes from its own settings (a default, teams, grants, owners and admins). A file's comes from Drive: its space, its shares, the trash. A second copy of who may see a file would drift from the first the moment someone ends a share.

## Decision

| # | Decision | Reason |
|---|---|---|
| 1 | **A Drive file's room id is derived from the file id** (`file-<id in lowercase>-<hex mask of its capitals>`, `fileRoomId` in `@admetos/collab/files`), one to one both ways. Ids of that shape are reserved: nobody creates one, and without Drive they answer as missing. The room is made the first time someone who may read the file opens it; a file nobody opens has none. | Room ids are lowercase and Drive's are not; a reversible id lets any route find the file without a lookup, and reserving the shape means no room made earlier can claim a file. |
| 2 | **Access to a file's room is Drive's, never the room's.** Collab asks Drive (`DriveStore.roomAccess`, a service binding) with the caller as themselves. Whoever reads the file may join, read and comment (Drive has no role narrower than reading); nobody edits a document or takes versions through the room; a trashed file's room is read only; a file that is gone or unreadable is a missing room. The room's stored permissions say nobody and are never read; its settings cannot be changed or the room deleted. Owners and admins get nothing Drive does not give them. | One source of truth for who sees a file. Existence stays information (ADR 0064 decision 2). |
| 3 | **Every join and every write asks Drive again; reads reuse its answer for at most 10 seconds** (`fileGrantTtlMs`). Ending a share stops the next write at once and every read within 10 seconds. | Joins and writes are where access matters most; reads (a discussion refetch, the inbox) would otherwise ask Drive several times a minute per viewer. |
| 4 | **Agents join through the same path, as themselves.** Drive answers for the agent's own reach (the workspace space, or a share to it). A mention of an agent the file does not reach notifies nobody and wakes nothing; a resident id is not a Drive principal, so it is reached through its agent. | An agent never borrows the access of the person who mentioned it. |
| 5 | **A thread anchors to a version** with collab's existing `anchor` string: `version:<ver_id>`, or `version:<ver_id>/page:<n>` for a page of a PDF. The room refuses an anchor that is not one of the file's versions. A new version changes nothing in the room, so a comment on version 1 stays on version 1. | Collab's anchor already carries a position; no new field. |
| 6 | **A file room's events are collab's own** (`com.admetos.collab.room.*`, `thread.*`, `comment.*`, `notification.created`), with the file's URN as `subject` instead of the room's or thread's. Data is ids only, as before. | The Graph reads a record's recent events by subject (ADR 0067), so the discussion shows up on the file. No new event types. |
| 7 | **The app's file sheet shows who else has the file open and its discussion**, from the existing `PresenceStack` and `Discussion`; a new thread attaches to the version on screen. The inbox takes a mention on a file back to the file. No new copy. | The same primitives as every other record's sheet. |

## Rejected

- **Mirroring Drive's shares into room permissions.** Two copies of who may see a file, kept in step by events that can arrive late or not at all; an ended share would keep working until the copy caught up.
- **A comments table in Drive.** A second implementation of threads, mentions, the inbox and live fan-out that collab already has and tests.
- **Rooms for every file at upload.** Most files are never discussed; a room costs a row and a Durable Object only when someone opens it.

## Invariants (tests)

- Share, then join: both people see each other and the viewer may comment; nobody may create, reconfigure or delete the room (`apps/drive/test/collab-room.test.ts`, the real collab service over the real Drive core).
- Unshare: the next write and join are refused at once, reads within the grant's lifetime.
- An agent with no share is refused join, read and write, and is not notified by a mention; with a share it joins and comments but never edits.
- Trash closes the room to new comments and resolves; restoring reopens it.
- A thread anchored to version 1 keeps that anchor after version 2 is uploaded; an anchor to a version the file never had is refused.
- Comment events name the file's URN and carry no comment text.
- File room ids round-trip and reject every other shape; without Drive they are missing; an owner Drive does not let read the file sees nothing (`packages/collab/test/files.test.ts`).

## Owner steps

Deploy Drive before collab, so the collab Worker's `DRIVE` binding (`admetos-drive`, entrypoint `DriveStore`) resolves. Until then file rooms answer as missing: nobody shows as present on a file and a comment on one is refused.
