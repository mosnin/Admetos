# Files storage service

[Files in the Admetos shell](files.md) covers browsing, preview formats, upload recovery and the connected-product picker. The service keeps its original Drive identifiers.

A workspace's files: what people keep, what products attach and what agents read and write. Decisions are in ADR 0053; the contract is `packages/contracts/src/drive.ts`; the service is `apps/drive`.

## Names

- Files: `urn:admetos:drive:file:fil_…`. Folders: `urn:admetos:drive:folder:fld_…`. Products store the URN, never a key or a URL.
- Spaces: `{kind: "workspace"}`, `{kind: "private", userId}`, `{kind: "app", appId}`, `{kind: "team", teamId}` (an Accounts team, `tem_…`; ADR 0053 decision 19). Owners and admins manage a team's space, the team's people edit it, and anyone else, agents included, reaches it only through a share; otherwise it answers "not found". A deleted team's space is a read-only archive: owners and admins read, download, trash and purge its files; nothing else changes there, and no share or link reaches it. A file's room for it is read only.
- Audience `urn:admetos:app:drive`.
- Scopes:
  - `drive:read` and `drive:write`, for people and agents.
  - `drive:app`, for an installed app's machine token, which works in its own space only. A confidential product declares this scope, obtains a grant in the installing organization and requests it alone with `client_credentials` and `resource=urn:admetos:app:drive`. See [machine tokens](tokens.md) and the [server SDK](../sdk/v1/attachments.md). Bind every display to a current product decision and the reviewed version.

## HTTP

Every route below except the part, link and signed routes takes `Authorization: Bearer <token>` for Drive's audience. Errors are `{error, message}` with status `not_found` 404, `invalid` 400, `forbidden` 403, `quota_exceeded` 413, `too_large` 413, `payment_required` 402, `conflict`, `upload_closed` and `link_exhausted` 409, `copy_widens` 403, `blocked` 451 and `unavailable` 503.

| Route | What |
|---|---|
| `GET /v1/files?folder=&space=&trash=&cursor=` | Page through a visible folder, root or trash. Use `q` with optional `cursor` for search. |
| `POST /v1/folders` `{name, parent?, space?}` | Create a folder in a writable space. |
| `GET /v1/usage` | Signed-in person's workspace storage limits, usage and reservations. |
| `POST /v1/uploads` `{name, bytes, folder?, space?, mediaType?, replace?, baseVersionId?}` | Reserve and open an upload. Answers `{uploadId, url, token, partBytes, parts, expiresAt}` (201). `replace` names a file to add a version to. |
| `PUT /v1/uploads/:id/parts/:n` | Bearer `dut_…`. Exactly `partBytes` bytes, the last part the rest. Sending a part again replaces it. |
| `GET /v1/uploads/:id` | Bearer `dut_…`. `{status, parts, received, expiresAt}`: what to resend. |
| `POST /v1/uploads/:id/complete` | Bearer `dut_…`. The committed file. [Receipt retries](../design/files-uploads.md#replay-a-receipt) recheck expiry and access. A newer member revision yields `409`. |
| `DELETE /v1/uploads/:id` | Bearer `dut_…`. Abort and release the reservation. |
| `GET /v1/files/:id` | The file, its versions and (for editors) its shares. |
| `GET /v1/files/:id/content?version=` | The requested version, or current bytes when omitted. `Range` is honoured. |
| `POST /v1/files/:id/url` `{download?}` | `{url, expiresAt}`: five minutes, for one version. |
| `DELETE /v1/files/:id` | Trash it. With `?forever=1`, purge a trashed file (people and apps only). |
| `GET /c/:file/:version?exp&d&sig` | A signed URL's bytes. |
| `GET /l/:token` | A link's bytes. |
| `GET /r/:token` | A file request (ADR 0053 decision 18), for whoever holds it: `{folderName, note, expiresAt}`. No sign-in. |
| `POST /r/:token/uploads` `{name, bytes, mediaType?}` | Open an upload into the request's folder, always a new file. Answers as `POST /v1/uploads` (201), its `url` under `/r/:token`. |
| `GET /r/dle_…`, `POST /r/dle_…/uploads` `{bytes, mediaType?}` | An edit link (ADR 0053 decision 24): `{name, bytes, mediaType, expiresAt}`, then a new version of its file through the same upload routes, at most 50 per link (then `link_exhausted`). `GET /l/dle_…` reads the file. |
| `GET /v1/activity?target=&cursor=` | Activity (ADR 0053 decision 23): `{items: [{id, at, action, actor, target, targetName}], cursor}`. No target: the workspace's, owners and admins only. |
| `GET /v1/memory/files`, `GET /v1/memory/files/:id/text` | Stored only (ADR 0053 decision 26); see Events. |
| `PUT /r/:token/uploads/:id/parts/:n`, `GET /r/:token/uploads/:id`, `DELETE /r/:token/uploads/:id` | Bearer `dut_…`, as for `/v1/uploads`; the status never names a file. |
| `POST /r/:token/uploads/:id/complete` | Bearer `dut_…`. `{name, bytes, blocked}`. A completed receipt requires a live link and an unexpired ticket. |

Bytes are served `inline` with their type only for images other than SVG, PDF, audio, video, plain text, CSV, JSON and Markdown. Everything else is served `attachment` as `application/octet-stream`. Every response carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.

Limits:

| What | Limit |
|---|---|
| Part | 8 MiB |
| File | 5 GiB |
| An upload stays open | 24 hours |
| Inline content over MCP | 1 MiB |
| Versions kept per file | 50 |
| The trash keeps a file | 30 days |
| A link | 90 days at most; an edit link 7 days at most, and only once the workspace turned edit links on |
| A file request | 30 days at most (7 by default); a note of 200 characters; 100 files (1,000 at most) and 1 GiB (10 GiB at most) by default |
| Calls to one file request | 300 a minute per request, 600 per address |

## MCP

`POST /mcp` (JSON-RPC, protocol `2025-06-18`) for people's and agents' tokens. App tokens are refused. The tools and their declarations are `DRIVE_TOOLS`; the manifest lists the same.

| Tool | Effect | Arguments |
|---|---|---|
| `list_files` | read, untrusted | `folder?`, `space?` (`workspace` or `shared`), `team?` (the top of a team's space) |
| `search_files` | read, untrusted | `query` |
| `read_file` | read, untrusted | `file`, `maxBytes?`: text files only |
| `get_file` | read, untrusted | `file` (a file or folder), `share?`. Its details, trashed or not, and never its content: `kind`, `name`, `trashed`; a file's `versionId`; a folder's `items` (live files and folders directly in it); with `share`, that share's `role`, grantee kind and end, for an editor. What the gateway reads back before undoing a call (ADR 0032) |
| `create_folder` | write | `name`, `parent?`, `team?` |
| `create_file` | write | `name`, `folder?`, `team?`, `mediaType?`, `text` or `base64`, `idempotencyKey` |
| `update_file` | write | `file`, `text` or `base64`, `idempotencyKey`. Answers `previousVersion` |
| `restore_version` | write | `file`, `version` |
| `move_file` | write | `file`, `folder?` (same space only) |
| `trash_file` / `restore_file` | write | `file` |
| `share_file` | external | `file`, `granteeKind`, `granteeId?`, `role`, `expiresInDays?`. Answers `shareId`, and `linkUrl` for a link |
| `unshare_file` | write | `share` |
| `plan_bulk` | read, untrusted | `op` (`move`, `trash` or `restore`), `files` (up to 100 file URNs), `folder` (a move only; null is the root). Changes nothing. Answers `plan`, `digest`, `count`, `expiresAt` (24 hours, as long as a held call waits), `items` (`file`, `name`, `from`, `to`), `unchanged` and `refused` (`file`, `reason`) |
| `copy_file` | write, 1 record | `file`, and `folder` or `team` for where it goes (else the top of the workspace's Drive). Answers the copy's `urn`, `name` and `versionId`; trashing it takes it back. An agent copies only within the source's own space; anywhere else is refused with `copy_widens` (ADR 0053 decision 20) |
| `list_activity` | read, untrusted | `file`: a file or folder URN, and `cursor`. Answers who did what and when, newest first, 50 a page, with `cursor` for older rows (ADR 0053 decision 23) |
| `plan_copy` | read, untrusted | `folder`, and `into` or `team` for where it goes. Changes nothing. Answers `plan`, `digest`, `count`, `expiresAt`, `folders`, `files` and `left`, applied with `apply_bulk_plan`, whose undo trashes the folder it made, unless it now holds something the copy did not make (skipped with `changed_since`). Within the source's own space only, as `copy_file` |
| `remember_folder` | external, 1 record, 1 recipient | `folder`. Lets agents use the folder's text files through Stored, which is told their ids in the same request (ADR 0053 decision 26). A person only; an agent's call is refused. Answers `{folder, remembered: true}`; `forget_folder` takes it back |
| `forget_folder` | write, 1 record, manual | `folder`. Stops it: Stored is told its files are gone in the same request. Remembering again is never automatic, because it tells another app |
| `get_bulk_plan` | read, untrusted | `plan`. Its maker only: `state` (`open`, `applied`, `expired`) and, once applied, `applied` and `skipped` |
| `apply_bulk_plan` | write, `count` records | `plan`, `digest`, `count`, all as `plan_bulk` answered. Answers `applied`, `skipped` (`file`, `reason`) and `undo` (`plan`, `digest`, `count`) |

A bulk plan (ADR 0053 decision 17) is applied by whoever made it, with its digest and count, before it expires; once finished, a later apply answers the same result. Each file is checked again as its single tool checks it, and changed only while its `revision` (moved on by every change to the file) is the one planned and a move's or a restore's folder is out of the trash, in the transaction that writes its event, audit row and outcome; anything else is `skipped`. An apply that stops halfway holds the plan for two minutes, then its maker may apply it again, which does only the files with no outcome yet. Applying answers the plan that puts back what it changed (`undo`, kept 30 days), which writes back each file's whole prior state (folder, and when and through which folder it was trashed); that is the declared inverse, so the gateway's undo runs it, and it skips any file changed since.

Every write with an inverse declares `observe` through `get_file` (`apply_bulk_plan` through `get_bulk_plan`, on `applied`), on the one field its inverse would undo: `create_file` and `update_file` the file's `versionId` (an edit since refuses the undo), `create_folder` its `items` (answered `0` when made, so a folder someone has filled is not trashed), `trash_file` and `restore_file` the `trashed` flag (`restore_file` answers `trashed: false`), `share_file` the share's `role` (a share someone ended reads as changed), and `remember_folder` the folder's `remembered` flag.

## The Admetos app

`DriveService` in `@admetos/contracts`, over the `DriveStore` service binding. Each method takes a `DriveCaller {orgId, userId, role, personal}` the app verified and answers `{ok: true, value}` or `{ok: false, code, message}`.

Upload parts go through the binding as well (`putPart`, `uploadStatus`, `completeUpload`, `abortUpload`, each with the ticket's id and credential). The app's Worker exposes them to its page under `/api/drive` (`apps/web/worker/drive.ts`):

| Route | Does |
|---|---|
| `GET /api/drive?folder=&space=private&trash=1` | One folder (or the top of the workspace, private or a team's space, `space=team:tem_…`, or the trash): `{folder, items, path}` |
| `GET /api/drive/search?q=`, `GET /api/drive/usage` | Search; bytes used and the quota |
| `GET /api/drive/files/:id`, `GET /api/drive/files/:id/open?download=1` | A file with versions and shares; a 302 to a five-minute signed URL |
| `GET /api/drive/folders/:id` | A folder's grants, for an editor (`getFolder`): `{shares}` |
| `POST /api/drive/folders` | `{name, parent, space?}` |
| `POST /api/drive/uploads` | `{name, bytes, mediaType?, folder, space?, replace?}`: answers `{handle, parts, partBytes}`, the handle sealing the upload's id and credential to the person |
| `POST /api/drive/uploads/:handle/parts/:n`, `GET /api/drive/uploads/:handle`, `POST …/complete`, `POST …/abort` | The parts (raw bytes, 8 MiB at most); `{state: "open", received}` or, once finished, `{state: "completed", versionId}` (retry completion without resending parts, and refresh the file on `409`); finish; give up |
| `POST /api/drive/items/:id/{rename,move,trash,restore,purge,shares}` | Rename, move, trash, restore and share files or folders. Single-item purge takes a file. Folder view links open in the Web reader. |
| `POST /api/drive/files/:id/versions/:v/restore`, `POST /api/drive/shares/:id/revoke` | Restore a version; end a share |
| `GET /api/requests/:dfvToken?folder=&cursor=` | A folder view link, with a path bounded by its shared root and a page of up to 100 live children |
| `GET /api/requests/:dfvToken/files/:id/content?v=&download=1` | Current version only. Rechecks the link, location and scan before each read, including byte ranges |
| `POST /api/drive/folders/:id/requests` | `{days, note?}` (1, 7 or 30 days): a file request on the folder. Answers `{share, linkUrl}`, the link `/r/<token>` on the app, shown once |
| `GET /api/requests/:token`, `POST /api/requests/:token/uploads`, `POST …/uploads/:handle/parts/:n`, `GET …/uploads/:handle`, `POST …/complete`, `POST …/abort` | A file request's holder, signed in or not: the folder's name and note; an upload whose handle is sealed to that request; a receipt `{name, bytes, blocked}`. Writes from this origin only; every dead token answers the same 404 |

Writes are refused unless they come from the app's own origin. Drive's refusals reach the page as `not_found` (404, also for `blocked`), `invalid` (400), `forbidden` (403), `full` or `too_large` (413), `unpaid` (402), `conflict` (409) and `unavailable` (503), never with Drive's message.

Identical bytes in one space are stored once (ADR 0053 decision 16). Purging answers `lastCopy`: true when no other live file the caller can see in the workspace holds the same bytes.

## A file's room

Comments and presence on a file live in collab, in the file's room (ADR 0073); Drive only answers who may be there. `roomAccess(caller, fileId)` on the `DriveStore` binding (`DriveRoomAuthority` in `@admetos/contracts`) takes a person `{kind: "person", orgId, userId, role}` or an agent `{kind: "agent", orgId, agentId}` as collab verified them, checks the file exactly as a read, and answers `{role, trashed, versionIds}` (newest first), or `not_found`. It is read only, and the caller is asked as itself: an agent reaches the workspace space and files shared with it.

## Events

`com.admetos.drive.*`, published as a platform publisher with `subject` the file's or folder's URN. The `data` schemas are `DRIVE_EVENT_DATA`, which is strict and holds ids only.

| Type | `data` |
|---|---|
| `file.created`, `file.versioned` | `org, fileId, space, by, versionId, version` |
| `file.moved` | `org, fileId, space, by, folderId` |
| `file.trashed`, `file.restored` | `org, fileId, space, by` |
| `file.deleted` | `org, fileId, space, by, reason` (`purged`, `trash_expired`, `organization_deleted`) |
| `file.blocked` | `org, fileId, space, by, versionId` |
| `file.shared` | `org, fileId, space, by, shareId, grantee` (kind), `role` |
| `file.unshared` | `org, fileId, space, by, shareId` |
| `folder.created` | `org, folderId, space, by` |
| `memory.folder_remembered`, `memory.folder_forgotten` | `org, folderId, by`. Stored only |
| `memory.file_added`, `memory.file_changed` | `org, fileId, folderId, versionId`. Stored only |
| `memory.file_removed` | `org, fileId, folderId`. Stored only |

`by` is `{type: user | agent | app | link, id}`; `link` is a file request or an edit link, by its share id. The cron acts as `{type: "app", id: "drive"}`.

### What Stored consumes (ADR 0053 decision 26)

The `memory.*` events reach the app `stored` and no other: the bus drops them for any other subscription, delivery, log read or pull consumer, and leaves them out of the realtime nudge and `/v1/activity` (`mayReceiveEvent` in the contracts). Stored subscribes to `com.admetos.drive.memory.*` and, for each event:

- `folder_remembered`: nothing to fetch; files follow as `file_added`. `folder_forgotten`: files follow as `file_removed`.
- `file_added`, `file_changed`: read the text with `GET /v1/memory/files/<fileId>/text` (Drive, with Stored's app token for the event's org). It answers `{versionId, text, truncated}`, the same text `read_file` gives (a text file's bytes, or a PDF's extracted text, up to 256 KiB). Keep it against `versionId`; a newer `file_changed` replaces it.
- `file_removed`: forget the file.

To start or to catch up, page `GET /v1/memory/files?cursor=` (`{items: [{fileId, folderId, versionId}], cursor}`, 200 a page). Both answer not found for any other caller, and for a file no longer remembered. Drive brings the list up to date on its sweep, 50 remembered folders a run, so changes reach Stored within one round of runs over the workspace's remembered folders, and each change is told once. Marking or unmarking a folder (the MCP tools `remember_folder` and `forget_folder`) tells that folder's files at once, in the same request.

## Billing

Each UTC day's peak bytes past 1 GiB is charged the next day at 20,000 micro-dollars per GiB-month (1/30 a day). The meter is `drive.storage`, the idempotency key `drive.storage:<org>:<day>`, and the token is Drive's platform meter token (`wallet:charge`). If billing refuses a charge, new bytes past 1 GiB are held until a later charge succeeds.
