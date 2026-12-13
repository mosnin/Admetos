# 0053 Admetos Drive: one place for a person's and a workspace's files

Status: accepted (2026-12-08). Builds on ADR 0002 (the org is the boundary, consent across it), 0011 (agent tokens), 0012 (the gateway), 0015 (personal workspaces), 0023 (rate limits), 0025 (tool declarations), 0029 (traces), 0033 (platform meters), 0036 (a platform service bound to Accounts), 0040 (taint), 0052 (Admetos Cloud). Code: `apps/drive`, `packages/contracts/src/drive.ts`. Spec: `docs/specs/drive.md`. The pages that show it belong to the Admetos app (ADR 0050, 0051), which calls the typed `DriveService` this ADR defines.

## Context

Every product stores files and each does it differently. Operate keeps page images in Convex storage. Scalar uses Uploadthing. Podium keeps recordings in S3. Symbolic externalizes evidence over 10 KB. A person who works across three products has three places their files live, three sets of sharing rules, and no way for an agent to find "the brief from last week" without knowing which product it came from. Agents make it worse: they write files too, and nothing records which agent wrote what, or lets a person take it back.

A Drive has to be four things at once: a place people keep files, a store products attach files to, a tool agents read and write through the gateway, and a meter that does not hand out unlimited storage for free.

## Decision

1. **A new platform service, `apps/drive`**, not a module of Accounts or of a product. Files are the largest data the platform will hold, and the riskiest to serve. Its own Worker, D1 and R2 bucket keep that risk out of Accounts' blast radius (ADR 0052 decision 3). Like the card vault, it is a platform publisher and a platform meter, so it needs no installation. It is first party, with id `drive` and audience `urn:admetos:app:drive`.

2. **Three kinds of space in a workspace.** `workspace` is shared by its members. `private` is one person's, inside a workspace. `app` is where an installed product's attachments live. Files belong to the workspace, never to a person: when a member leaves (`member.removed`), their private space passes to the owners and admins, and nothing is deleted. A solo account's files are the `workspace` space of its personal workspace.

3. **Access is a level computed per node, never stored per file.**

   | Who | Workspace space | Their own private space | Another's private space | An app's space |
   |---|---|---|---|---|
   | Owner or admin | manage | manage | nothing, unless that person has left | manage |
   | Member | edit | manage | nothing | nothing |
   | Agent | edit | none | none | none |
   | An installed app | nothing | nothing | nothing | manage its own space only |

   Shares raise the level on a file or folder and on everything below it (a recursive walk over the ancestors). A share goes to a person, an agent, another workspace or a link. A share to another workspace takes a manager, gives view only, and is read only by a member of that workspace who names the share id as consent in the `admetos-consent` header (ADR 0002). A link is view only and must end within 90 days. Anything a caller cannot reach answers "not found", because existence is information. Reads need `drive:read` or `drive:write`; writes need `drive:write`; an app token needs `drive:app`.

4. **Uploads go through Drive's Worker, not straight to R2 with presigned URLs.** A presigned S3 URL needs S3 keys in the Worker, and while the upload happens it can enforce neither the declared size, nor the exact part sizes, nor the quota. Drive issues an upload ticket instead: `POST /v1/uploads` reserves the bytes against the quota and returns a one-use credential (`dut_…`, stored only as its digest) and a part count. The client `PUT`s fixed 8 MiB parts to `/v1/uploads/:id/parts/:n`. 8 MiB is above R2's 5 MiB minimum part and far under the 100 MB request body of the smallest zone plan. A 5 GiB file is 640 parts of the 10,000 R2 allows. Each part is checked to the byte and may be sent again, which is how an upload resumes: `GET /v1/uploads/:id` says which parts arrived. `POST /complete` moves the upload from `open` to `completing` with one compare-and-set, so two completions cannot both run. A crash while completing is finished by the cron after 5 minutes. An upload not completed in 24 hours is aborted and its reservation released.

5. **Versions, the trash, and deleting.** A new upload to a file is a new version. Restoring a version adds a version that points at the same bytes, so nothing is copied and nothing is lost, and storage is counted once. Fifty versions are kept per file. Trashing a folder trashes what is in it. Restoring brings it all back, and a file whose folder stays in the trash comes back to the root. The trash empties after 30 days. Only a person, or an app in its own space, deletes forever, and only from the trash. Agents never do: no MCP tool deletes.

6. **What a file is comes from its bytes.** Drive sniffs the first 512 bytes (magic numbers, then UTF-8 text). The declared type is a hint only for text types, so bytes that are a PNG are a PNG whatever the uploader said. Drive serves a file inline only for types a browser shows safely (images other than SVG, PDF, audio, video, plain text, CSV, JSON, Markdown), and only as a download otherwise. Every response carries `nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`, so HTML or SVG uploaded to Drive can never run as a page on Drive's origin.

7. **A scan hook.** `Scanner` is a port that runs before a version becomes readable. The built-in scanner blocks the EICAR test string and executables (PE and ELF). A blocked version is recorded and announced (`file.blocked`) and is never served, signed, linked or indexed. An owner wanting a real engine binds one behind the same port.

8. **Search is full text in D1, semantic behind a port.** File names and the first 32 KiB of text are indexed in an FTS5 table. A query is quoted word by word, so nothing in it is FTS syntax. Semantic search is a `SemanticIndex` port; its Vectorize adapter keeps one namespace per workspace, and it is off until `DRIVE_EMBEDDING_MODEL`, `VECTORS` and `AI` are all set. The index only proposes candidates: each one is checked against the caller's level before it is returned, so a stale index entry cannot leak a file.

9. **Previews are cheap and come after the upload.** Images and PDFs preview by being served inline through a five-minute signed URL. Text files carry a 500-character excerpt. Once a version is clean, Drive makes the rest in the background (the Worker's `waitUntil`, and the cron for anything missed), never in the upload's way: a thumbnail of an image (a WebP at most 512 px on its longest side) through a `Thumbnailer` port whose adapter is the Cloudflare Images binding, checked for size before it is decoded; and the plain text of a PDF, read in the Worker from its page content and ToUnicode maps with the runtime's own decompression, no library (`pdftext.ts`). Both are stored beside the bytes (`p/<org>/<file>/<version>/thumbnail` and `/text`), one per stored object, so the same bytes have one preview, and they are deleted with the object. A PDF's text is indexed and carries the excerpt like a text file's, and `read_file` returns it. Only files up to 20 MiB are read; an image without the binding, a damaged file or one that fails three times simply has none. A thumbnail is served only through the check the file's bytes are under (`GET /v1/files/:id/thumbnail`, `DriveStore.thumbnail`), so a file someone may not read answers not found as before. A preview never runs the file.

10. **Storage is metered daily into the wallet.** Each day's peak bytes, past a free allowance of 1 GiB per workspace, is charged the next day at $0.02 per GiB-month (1/30 a day). That is above R2's $0.015. The charge is one `POST /v1/usage` keyed `drive.storage:<org>:<day>`, so a retry never charges twice. If billing refuses for lack of funds, new bytes past the free allowance are held until a later day is paid. Reads, deletes and the trash are never held. If billing is unreachable, the day stays unbilled and is retried. The quota (10 GiB personal, 100 GiB team by default) is a separate ceiling, reserved with compare-and-set.

11. **Events are `com.admetos.drive.*`, ids only.** The types are `file.created`, `file.versioned`, `file.moved`, `file.trashed`, `file.restored`, `file.deleted`, `file.blocked`, `file.shared`, `file.unshared` and `folder.created`. The payloads are strict schemas: workspace, file id, space kind, version id and number, who did it (`{type: user | agent | app, id}`), a reason, a grantee kind and a role. A name, size, type or content cannot reach the bus, and a test proves the schemas reject them. Events go through the outbox in the same batch as the change.

12. **Agents use twelve MCP tools, declared with their effects (ADR 0025)**, and three more for bulk changes (decision 17).
    - Reads, all `output: "untrusted"` (ADR 0040): `list_files`, `search_files`, `read_file`, and `get_file` (details without content, which the gateway reads back before an undo, ADR 0032). A file is input somebody else wrote, so reading one taints the caller at the gateway.
    - Writes, each with its way back:
      - `create_folder` and `create_file`, undone by `trash_file`.
      - `update_file`, undone by `restore_version` from `/result/previousVersion`.
      - `restore_version` and `move_file`, both manual.
      - `trash_file` and `restore_file`, each the other's way back.
      - `unshare_file`, manual.
    - `share_file` is `external`, one record and one recipient, undone by `unshare_file`.

    `create_file` and `update_file` take an idempotency key. The same key with the same arguments answers the first result; with other arguments it is refused. Every agent write is attributed to the agent in the file's `createdBy`, the version, the audit log and the event. An agent edits only the workspace space and what is shared with it, never shares to another workspace, and never deletes.

13. **Products reference files by URN.** The URN is `urn:admetos:drive:file:<id>`, never a key or a URL. An installed app attaches files into its own app space with an app token (`drive:app`), and it decides who in the product sees what it attached. When a page needs the bytes, the product checks its own access, then asks Drive for a five-minute signed URL (`POST /v1/files/:id/url`, HMAC over file, version, expiry and disposition). A signed URL names a version, so it shows what was there when it was made. Another app cannot see an app's space. Owners and admins can, so a removed app's attachments stay the workspace's.

14. **Accounts hands Drive its lifecycle events over a service binding** (`DRIVE` to the `DriveStore` entrypoint), after the bus, like the card vault (ADR 0036 decision 10):
    - `member.removed` marks the person departed and ends the shares to them.
    - `member.role_changed` and `member.teams_changed` (which carries the role) apply newest first by `membershipVersion` (`membershipChangeApplies`, the version kept per person in `member_mark`, which a removal never resets). One that applies holds the person's file requests to their new role, and revokes in the same batch those the new role could not make (decision 18).
    - `agent.revoked` ends the agent's shares.
    - `installation.removed` changes nothing: the files stay.
    - `organization.deleted` refuses new bytes at once, ends every share in or to the workspace, and the cron purges its files.

    Each event is applied once (deduplicated by event id), only when its data names the envelope's workspace.

15. **The Admetos app's API.** `DriveService` in `@admetos/contracts` is the typed interface the Admetos app calls over the `DriveStore` binding. It covers list, get, search, folders, upload tickets, rename, move, trash, restore, purge, versions, shares, signed URLs and usage. The app passes a `DriveCaller` it verified (workspace, person, role, personal or not). Drive checks every node against it again, and a refusal comes back as a result with a code and a message, never as a throw. An upload's parts come through the binding too (`putPart`, `uploadStatus`, `completeUpload`, `abortUpload`, authorised by the ticket's credential as on `PUT /v1/uploads/:id/parts/:n`), because the app's page talks only to its own origin (ADR 0050): the page sends each part to the app's Worker, which holds the credential sealed inside an opaque handle bound to the person who began the upload. A folder listing names the folders above it (`path`), as far up as the caller may see, for breadcrumbs.

16. **The same bytes are stored once in a space.** Drive already keeps each version's SHA-256. When an upload completes clean and the live current version of another file in the same space (same workspace, same space, same digest and size, scanned clean, not trashed) already holds those bytes, the new version moves to that object and the bytes are not counted against the quota a second time (`file_version.counted = 0`). Deduplication never crosses a space, because a private space must not learn what another space holds. The version is first committed reading the upload's own copy; one later transaction moves it, and only while a version that counts the other object's bytes still exists and nothing else reads the copy, so a purge that commits first leaves the version on its own copy. Pruning, purging and restoring decide the count, the hand-over and which objects they held inside the transaction that deletes or copies the reference, reading each object key from the rows as they stand then, and an object is deleted only after that transaction, when a fresh check finds no version reading it. An object no version reads can never be read again, because every new reference is copied from a row inside its own transaction, so that check cannot be overtaken. A file never points at an object that is gone, and usage stays the bytes actually stored.

17. **Bulk changes answer a plan first, and apply only that plan** (amended 2026-12-13). `plan_bulk` takes up to 100 files and an operation (move, trash or restore) and changes nothing: it answers each file it would change with where it would go, the files already as asked, the files refused with the single tool's reason, and a plan id and a SHA-256 digest over the plan. The plan is stored with ids and each file's state as it stood (its folder, whether it is trashed, and its revision, a number every change to the file moves on, so a trash undone by a restore still counts as a change), never a name or content, for 24 hours (as long as a held call waits for approval, ADR 0026), for the principal that made it. `apply_bulk_plan` takes the plan id, its digest and its count: anyone else, a wrong digest or count, or an expired plan is refused. Each file is checked again exactly as its single tool checks it (only a move asks about the folder it goes to), then changed with its event, its audit row and its recorded outcome in one transaction, only while its revision is the one planned; a file changed since is reported `skipped`, never changed with what it holds now. An apply holds the plan under a two-minute lease renewed with every file; if it stops halfway, the plan's maker applies it again once the lease runs out, and that does only the files with no outcome yet. The answer and the plan that takes it back are made from the recorded outcomes once every file has one, and a later apply answers the same. The plan is a `read` (it changes no file); applying is a `write` whose cardinality is the `count` argument, so a held call (ADR 0026) shows how many files it touches, and the count is checked against the plan. Applying answers the plan that puts every changed file back (a move back, a restore for a trash, a trash for a restore), recording each file's whole prior state (its folder, and when and through which folder it was trashed) and writing all of it back, so a file restored out of a trashed folder goes back under that folder; kept 30 days like the gateway's journal entry, and that is the declared inverse (ADR 0032): undo applies it, and it skips any file changed since. The applied plan is read back through `get_bulk_plan` before an undo. Agents trash in bulk only where they may trash one file, and still never delete. Purging a file answers `lastCopy`, whether any other live file the caller can see in the workspace still holds the same bytes; files the caller cannot see are not asked about, so the answer says nothing about a space they cannot reach, and deduplication itself stays within a space (decision 16).

18. **A file request is an upload-only link on a folder** (amended 2026-12-13). A person who may put a link on a folder (an editor in the workspace's space, the manager of any other space; never a product's own space) may make a file request on it: a link share with role `upload`, a note of one line up to 200 characters, an end within 30 days (7 by default), and caps on how many files (100 by default, at most 1,000) and how many bytes (1 GiB by default, at most 10 GiB) it takes. An agent never makes one, because it opens the workspace to people outside it, and Drive's MCP tools cannot name the role. The token (`dfr_`) is answered once and stored only as its SHA-256 digest; revoking the share ends it, and aborts its uploads still open. Whoever holds the token may read the folder's name and the note, and send files into the folder through the same resumable upload (`/r/<token>`, or the `DriveStore` binding with the holder's address). They learn nothing else: no listing, no file of the folder (theirs included), no versions, no names; finishing an upload answers only the name and size they sent and whether the scan refused it. Each upload is a new file, whatever its name, so a clash reveals nothing. The upload's own credential opens nothing on Drive's ordinary upload routes; each call needs the request's token too. Every call asks afresh whether the request still stands: an unknown, malformed, revoked or expired token, a folder trashed or gone, a workspace being deleted, a maker who left the workspace, and a maker who may no longer link there (checked again with their role as Drive last heard it: the one they made it under, then each role change Accounts hands over, decision 14) all answer the same "not found". A role change that leaves the maker unable to make the request revokes it at once, so it shows as ended, not only refused. A completion a crash left half done is finished by the cron only while its request still stands; otherwise the upload is aborted, its file slot, bytes and reservation given back and its object deleted. Revoking a request ends its uploads still open, and those whose completion has gone five minutes unanswered. A file sent this way belongs to the folder's space, is scanned, counts against the space's quota, and is created by actor `link` (the share's id) in the file, its events and the audit log. Each upload takes one file and its bytes from the request's caps in one compare-and-set before the quota is reserved, so uploads at once cannot pass them; an upload aborted, expired or refused by the quota gives them back. Calls to a request are counted per token and per address (300 and 600 a minute) before the token is looked up, so a refusal says nothing about which it was. What a holder sends is untrusted for agents like any file (`read_file`'s output label).

## Rejected

- **Presigned R2 uploads.** They need S3 credentials in the Worker, and the size, type and quota cannot be checked until after the bytes land (decision 4).
- **Drive as a module of Accounts.** Accounts' database and Worker would carry the platform's largest and riskiest data.
- **A file's owner is its uploader.** The person who leaves would take the workspace's files with them, or block their deletion. Files belong to the workspace.
- **Agents may delete.** Nothing an agent does to a file should be beyond a person's undo. Agents trash; people empty the trash.
- **Serving the declared type.** An uploaded HTML or SVG would run on Drive's origin.
- **Copy-on-restore for versions.** It doubles storage for nothing. The restored version points at the same object, and the object is deleted only when no version points at it.

## Invariants as tests

`apps/drive/test`:

- **Uploads.** A one-part and a two-part upload. A part sent again replaces the first. Wrong part sizes are refused. A repeat completion answers the same file. A wrong credential answers "not found". The quota is reserved with compare-and-set and released on abort and expiry. Over 5 GiB is refused. Writes past the free allowance are held after a refused charge, while reads are not.
- **Content.** The bytes decide the type. EICAR and executables are blocked, never served, signed or found by search, and announced as `file.blocked`.
- **The same bytes, stored once.** Identical uploads in a space keep one object, are counted once, and the object goes only with the last file that points at it. Bytes are never shared across spaces or workspaces, nor with a trashed file.
- **Versions and the trash.** A restored version adds a version and storage is counted once. Pruning past 50 keeps bytes another version points at. Trashing and restoring a folder takes what is in it. Purge works only from the trash and never by an agent. The trash empties after 30 days, the bucket ends up empty and usage returns to zero. A file moves only within its own space.
- **Access.**
  - A private space stays private from admins until its owner leaves.
  - Shares reach a person, an agent or a link only as far as granted, and a link expires.
  - Another workspace reads only with the share named as consent, only after a manager shared it, and never after that workspace is deleted.
  - An app's space stays hidden from other apps, members and agents. A signed URL fails once tampered with or expired.
  - A read-only token changes nothing.
- **Personal Drive.** It exists on first touch with the personal quota.
- **Lifecycle.** A deleted workspace refuses new bytes and its files are purged. An envelope naming another workspace is ignored. Each event is applied once.
- **The cron.** An upload left completing by a crash is finished once, and a file request's only while the request stands.
- **Metering.** A day is priced in whole micro-dollars. Each finished day is billed once under its key. A refused charge holds writes and a paid day lifts the hold. Days under the free allowance never call billing.
- **MCP.**
  - The manifest's `mcp.tools` equals `DRIVE_TOOLS`, and every read is untrusted.
  - Agent writes are attributed in the audit log.
  - Idempotency keys behave as decision 12 says.
  - An agent never reaches a private space or another workspace.
  - App tokens are refused at `/mcp`.
  - The conformance kit's token and policy rules pass.
- **Bulk plans** (`bulk.test.ts`). Applying moves exactly the planned files. A file renamed, moved or trashed after the plan, trashed and restored again, or a move whose folder went to the trash, is skipped. An apply that stops halfway is resumed by its maker once its lease runs out and changes each file exactly once. A plan allows a file exactly when its single tool does. Another principal, a wrong digest or count, and an expired plan are refused. A second apply changes nothing. Over 100 files is refused. An agent never reaches a private file through a plan and never purges. The answered plan puts the files back and skips one changed since. Purging says whether the caller can still see a copy of the bytes, and never counts one they cannot see.
- **File requests** (`requests.test.ts`). A file sent through a request lands in its folder created by the request, with its events and audit, and counts against the quota. The holder learns the folder's name and the note and nothing else, not even what they sent; a name that clashes makes a new file. An expired, revoked, unknown or malformed token answers the same "not found", over HTTP the same 404. Caps hold when uploads start at once, and an aborted or expired upload gives its share back. A trashed folder stops the request mid-upload, and so does its maker leaving. A role change that takes away the maker's right revokes it, newest change first, and one delivered late changes nothing. A completion stranded by a crash lands only while its request stands; after a revoke, an expiry, a trashed folder or the maker leaving it is aborted, nothing created and nothing charged. An agent, a viewer, and an editor of someone else's private folder cannot make one. EICAR is blocked and the holder is told only that. Calls past the limit per request and per address answer 429.
- **HTTP.** Sniffed HTML is served as an attachment with the sandbox CSP. Ranges answer 206. An app's upload, its signed URL and its image work, while a member gets 404.
- **Migrations.** The audit log is append-only. Credentials are stored only as digests. Rebuilding the tables for file requests keeps every row, its foreign keys and the append-only log, and a request can only be a link on a folder with an end and caps it cannot pass.

`packages/contracts/test/cloud.test.ts`: Drive's part size and file limit hold against R2's and the zone's limits.

## Migration path

There is nothing to migrate in the platform: Drive is new. Products move one surface at a time. Each stores URNs for new files and keeps reading what it already has. Operate is first (page images, below). Its existing Convex images keep working. A one-off copy of old files into Drive is optional and goes through the same upload API.

## Security boundary

- Drive trusts Accounts' tokens (audience `urn:admetos:app:drive`) and the `DriveStore` binding, nothing else.
- Upload credentials and link tokens are stored only as SHA-256 digests.
- Signed URLs are HMAC-SHA256 under `DRIVE_URL_SECRET` and last five minutes. Without that secret Drive answers 503 rather than sign with nothing.
- Every refusal to read is "not found". The rate limits are per principal, per workspace and per address for transfers.
- A file request's holder reaches only `/r/<token>` (and the binding's request methods): the folder's name, the note, and uploads into the folder. Its token and its uploads' credentials are stored only as digests, its refusals are one "not found", and its calls are counted per token and per address.
- Bytes are served only from Drive's origin, sandboxed.
- Events and audit rows hold ids only.
- File contents never reach a log or an event. Agents get text through `read_file`, and the gateway taints them for it.

## The solo account

A person with no team has a personal workspace (ADR 0015). Its first call to Drive (list, upload or `create_file`) creates its usage row with the personal quota. There is no folder to create, nothing to install and no bucket to provision. The first 1 GiB is free.

## How products adopt it (Operate, proven here)

- **Turning it on.** With `ADMETOS_DRIVE_URL` set on Convex and the workspace mirroring an Admetos org, a page image dropped into the editor goes through a Convex action. That action checks page access and mints an app token for Drive (`drive:app`, client credentials, cached), then starts an upload in Operate's app space.
- **Uploading.** The browser `PUT`s the bytes with the upload credential and completes the upload.
- **Storing.** The page's markdown stores `![alt](urn:admetos:drive:file:<id>)`.
- **Rendering.** The editor resolves the URN through a second action, which checks page access and asks Drive for a signed URL.
- **Fallback.** Without Drive the editor keeps Convex storage, so nothing changes until the owner turns it on.

## Owner steps

1. Create the buckets `admetos-drive` and `admetos-drive-preview`, and the D1 databases `admetos-drive` and `admetos-drive-preview`. Put the database ids in `apps/drive/wrangler.toml`.
2. Apply the migrations to each database: `wrangler d1 migrations apply admetos-drive` (and `--env preview`).
3. Set the secrets on each Worker: `DRIVE_URL_SECRET` (32 random bytes, base64), `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET`, `EVENTS_URL` and `BILLING_URL`.
4. Register Drive as a first-party app with id `drive` and the manifest `apps/drive/admetos.app.json`. Give its client the scopes `events:publish` and `wallet:charge`.
5. Bind `DRIVE` on Accounts (already in `apps/accounts/wrangler.toml`) once Drive is deployed.
6. Point `drive.admetos.org` at the Worker.
7. For Operate:
   - Set `ADMETOS_DRIVE_URL` on its Convex deployment.
   - Make sure its Admetos client may request `drive:app` for `urn:admetos:app:drive`.
   - Add Drive's origin to Operate's CSP `img-src` and `connect-src`.
8. Optional: bind `VECTORS` (a Vectorize index of 1,536 dimensions or fewer) and `AI`, and set `DRIVE_EMBEDDING_MODEL`, to turn semantic search on.
9. Optional: bind Cloudflare Images as `IMAGES` to turn image thumbnails on (PDF text needs nothing).
