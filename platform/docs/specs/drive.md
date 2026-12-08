# Drive

A workspace's files: what people keep, what products attach and what agents read and write. Decisions are in ADR 0053; the contract is `packages/contracts/src/drive.ts`; the service is `apps/drive`.

## Names

- Files: `urn:admetos:drive:file:fil_…`. Folders: `urn:admetos:drive:folder:fld_…`. Products store the URN, never a key or a URL.
- Spaces: `{kind: "workspace"}`, `{kind: "private", userId}`, `{kind: "app", appId}`.
- Audience `urn:admetos:app:drive`.
- Scopes:
  - `drive:read` and `drive:write`, for people and agents.
  - `drive:app`, for an installed app's machine token, which works in its own space only.

## HTTP

Every route below except the part, link and signed routes takes `Authorization: Bearer <token>` for Drive's audience. Errors are `{error, message}` with status `not_found` 404, `invalid` 400, `forbidden` 403, `quota_exceeded` 413, `too_large` 413, `payment_required` 402, `conflict` and `upload_closed` 409, `blocked` 451 and `unavailable` 503.

| Route | What |
|---|---|
| `POST /v1/uploads` `{name, bytes, folder?, space?, mediaType?, replace?}` | Reserve and open an upload. Answers `{uploadId, url, token, partBytes, parts, expiresAt}` (201). `replace` names a file to add a version to. |
| `PUT /v1/uploads/:id/parts/:n` | Bearer `dut_…`. Exactly `partBytes` bytes, the last part the rest. Sending a part again replaces it. |
| `GET /v1/uploads/:id` | Bearer `dut_…`. `{status, parts, received, expiresAt}`: what to resend. |
| `POST /v1/uploads/:id/complete` | Bearer `dut_…`. The file. A repeat answers the same file. |
| `DELETE /v1/uploads/:id` | Bearer `dut_…`. Abort and release the reservation. |
| `GET /v1/files/:id` | The file, its versions and (for editors) its shares. |
| `GET /v1/files/:id/content` | The bytes. `Range` is honoured. |
| `POST /v1/files/:id/url` `{download?}` | `{url, expiresAt}`: five minutes, for one version. |
| `DELETE /v1/files/:id` | Trash it. With `?forever=1`, purge a trashed file (people and apps only). |
| `GET /c/:file/:version?exp&d&sig` | A signed URL's bytes. |
| `GET /l/:token` | A link's bytes. |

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
| A link | 90 days at most |

## MCP

`POST /mcp` (JSON-RPC, protocol `2025-06-18`) for people's and agents' tokens. App tokens are refused. The tools and their declarations are `DRIVE_TOOLS`; the manifest lists the same.

| Tool | Effect | Arguments |
|---|---|---|
| `list_files` | read, untrusted | `folder?`, `space?` (`workspace` or `shared`) |
| `search_files` | read, untrusted | `query` |
| `read_file` | read, untrusted | `file`, `maxBytes?`: text files only |
| `get_file` | read, untrusted | `file` (a file or folder), `share?`. Its details, trashed or not, and never its content: `kind`, `name`, `trashed`; a file's `versionId`; a folder's `items` (live files and folders directly in it); with `share`, that share's `role`, grantee kind and end, for an editor. What the gateway reads back before undoing a call (ADR 0032) |
| `create_folder` | write | `name`, `parent?` |
| `create_file` | write | `name`, `folder?`, `mediaType?`, `text` or `base64`, `idempotencyKey` |
| `update_file` | write | `file`, `text` or `base64`, `idempotencyKey`. Answers `previousVersion` |
| `restore_version` | write | `file`, `version` |
| `move_file` | write | `file`, `folder?` (same space only) |
| `trash_file` / `restore_file` | write | `file` |
| `share_file` | external | `file`, `granteeKind`, `granteeId?`, `role`, `expiresInDays?`. Answers `shareId`, and `linkUrl` for a link |
| `unshare_file` | write | `share` |

Every write with an inverse declares `observe` through `get_file`, on the one field its inverse would undo: `create_file` and `update_file` the file's `versionId` (an edit since refuses the undo), `create_folder` its `items` (answered `0` when made, so a folder someone has filled is not trashed), `trash_file` and `restore_file` the `trashed` flag (`restore_file` answers `trashed: false`), and `share_file` the share's `role` (a share someone ended reads as changed).

## The Admetos app

`DriveService` in `@admetos/contracts`, over the `DriveStore` service binding. Each method takes a `DriveCaller {orgId, userId, role, personal}` the app verified and answers `{ok: true, value}` or `{ok: false, code, message}`.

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

`by` is `{type: user | agent | app, id}`. The cron acts as `{type: "app", id: "drive"}`.

## Billing

Each UTC day's peak bytes past 1 GiB is charged the next day at 20,000 micro-dollars per GiB-month (1/30 a day). The meter is `drive.storage`, the idempotency key `drive.storage:<org>:<day>`, and the token is Drive's platform meter token (`wallet:charge`). If billing refuses a charge, new bytes past 1 GiB are held until a later charge succeeds.
