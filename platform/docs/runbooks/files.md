# Connecting Admetos Files to Cloudflare

Files ships with Admetos Web and Accounts. The existing `admetos-drive` Worker owns the private R2 binding and D1 metadata. The bytes never go into a browser database. The [feature guide](../specs/files.md) explains the account model and the picker.

## Local verification

Use Node 24 and pnpm 10.28.0 in `platform/`.

```sh
pnpm install --frozen-lockfile
pnpm --filter @admetos/drive files:config
pnpm --filter @admetos/e2e files
```

The [test command](../testing/files.md) runs the signed-in Web path, local Cloudflare workers and Chromium. It requires no production credentials. It does not verify the existence or permissions of a live bucket.

Treat `/r/*`, `/api/requests/*`, `/l/*`, signed content URLs, download tickets and upload handles as private capabilities. Exclude them from access logs, analytics, error reporting and shared caches. Use the existing no-referrer and no-store response policies on the public Web routes.

The Files Worker records the registered route pattern in its request log and server span. Unknown or uninitialized paths use `/:unknown`. Private paths include `/visit/*`, `/z/*`, `/v1/selections/*` and `/v1/uploads/*`. Keep these paths, fragments, request bodies, query strings, cookies and authorization headers out of proxy, CDN, analytics, Worker invocation and third-party product logs as well. Application code cannot filter provider access logs. Verify those settings with synthetic identifiers before onboarding people.

## Bind the right environment

Review the [data location inventory and optional EU storage setup](files-location.md) before provisioning.

| Environment | Storage Worker | D1 database | Private R2 bucket |
| --- | --- | --- | --- |
| Production | `admetos-drive` | `admetos-drive` | `admetos-drive` |
| Storage preview | `admetos-drive-preview` | `admetos-drive-preview` | `admetos-drive-preview` |

1. Confirm the Cloudflare account and environment. Use Wrangler's supported login or inject a scoped API token through the deployment system. Keep credentials out of the repository, chat, browser and build logs. Check the existing [Cloudflare infrastructure](cloudflare.md) before provisioning. Terraform already declares both buckets. Reuse existing databases and buckets, importing them into management when necessary. Only provision missing resources in the intended account.
2. Keep the buckets private. Bind R2 to the storage Worker as `FILES`, D1 as `DB` and the rate limiter as `RATE_LIMITER`. Use HTTPS service hosts. Keep the existing five-minute cron. An R2 lifecycle rule that aborts abandoned multipart uploads should allow the 24-hour recovery window. Do not expire live objects by age. [Check lifecycle rules and locks](files-recovery.md#resolve-a-bucket-warning) before rollout.
3. For production, verify that the Web client is registered from `apps/web/admetos-app.json` with the correct callback and logout URLs in Accounts. Web and Accounts both need the `DRIVE` service binding to `admetos-drive` at `DriveStore`. Accounts supplies membership and installation checks. The storage Worker uses the existing audience `urn:admetos:app:drive`. Do not rename these identifiers.
4. Use the config command below to create deployment-local Wrangler files. It only reads Cloudflare with `--discover`. The command will not overwrite a different existing config or deploy anything. An ordinary check validates the binding templates. Add `--require-ready` to fail on unresolved identifiers.

For production, set the non-secret identifiers `CLOUDFLARE_ACCOUNT_ID`, `FILES_SCANNER_SERVICE` and `FILES_WEB_CLIENT_ID` in the deployment environment. Discovery reads Wrangler's D1 inventory and checks that the named R2 bucket exists. Alternatively, provide `FILES_D1_ID` and `ACCOUNTS_D1_ID` from the infrastructure inventory and omit `--discover`.

### Updating storage and search

**Before deploying the Files Worker**, apply the pending D1 migrations through at least `0092` in order. Use the [migration and release procedure](#migration-and-release) for the selected environment. Rehearse the upgrade over synthetic pending work first.

| Migration | Operational change | Verification |
| --- | --- | --- |
| [0090](../../apps/drive/migrations/0090_cleanup_retry.sql) | Adds retry times, attempts and per-insert receipts to `file_cleanup`. Old jobs are immediately eligible. | Verify that a failed deletion stays queued while unrelated stages progress. A late acknowledgement must leave a replacement job intact. |
| [0091](../../apps/drive/migrations/0091_multipart_cleanup.sql) | Stages new multipart handles and copies outstanding aborts to a recovery queue. Existing open tickets keep their handles. | Confirm a pre-upgrade transfer still completes. Cancel a second transfer. Check that quota returns once and the abort queue drains. |
| [0092](../../apps/drive/migrations/0092_recovery_age.sql) | Timestamps outstanding cleanup jobs and all new entries. The backfill updates both pending queues. Review their size before applying. | Confirm existing generations, phases and retry times survive. Run `files:health --reconcile` at rollout and again after 30 minutes. |

Keep the five-minute schedule active. Verify an enabled incomplete-upload abort rule covers all of `o/` and leaves at least 24 hours for recovery. Review [backlog counts](files-recovery.md#investigate-a-cleanup-backlog) during rollout. An older Worker can acknowledge pre-existing aborts, but cannot recover a new start abandoned before its reservation. Keep the new scheduler or a compatible repair build until the queues drain. Retain the additive schema on rollback.

Keep the Web session key stable during an ordinary rolling upgrade. A signed-in
tab with an unexpired upload started before workspace-bound handles can finish
or cancel a new file in its original workspace. Publish the storage Worker
first. Web checks the original credential, uploader, workspace, membership and
destination through that binding on every request. A missing or unavailable
binding returns 503 so the client can retry. Switching workspace or losing
access closes this path. For an older tab with no audience review, Files
checks the folder and its ancestors again in the publication transaction.
If the folder moved or gained a reader during the upload, the transfer stops
and its reservation is released. Reopen Files to check the new audience
before starting again. A completed upload can be confirmed again only while
that exact revision is current and visible. Earlier uploads stay out of the
recovery list. For a replacement from an old tab, reopen the current file in
Files and review its version before uploading again. Unfinished reservations
expire after 24 hours and the normal sweep releases them.

Migration 0089 stores ordered checksums for new clean multipart uploads in D1, once per distinct object within the workspace. Allow 64 bytes per 8 MiB part plus row overhead. The largest supported object has 640 parts. The last reference releases the index. Existing objects without an index still support checked downloads in one tab.

The optional device export uses a domain-separated HMAC of the actor, workspace, item and version under `DRIVE_URL_SECRET` to derive an AES-256-GCM key. The browser uses fresh nonces and binds each encrypted piece to its index and checksum. The key is available only after normal download, offline and copy checks and is never an access credential. Protect `verifyBytes` responses like file contents. Never log, cache or trace their bodies. Rotating the secret retires existing progress folders. Let members know that they may need to restart transfers and remove the old encrypted parts manually. Recovery does not extend the lifetime of an upload reservation.

Migration 0088 indexes clean versions by workspace, byte size and ID. Apply it before deploying the updated storage Worker and Web. Check **Storage → Review older versions** with two members. The manager should see aggregate totals and no names from another member’s private files unless access was granted. Test a copied revision and a unique revision before relying on a cleanup estimate.

Migration 0087 adds private folder upload receipts. Apply it before deploying the storage Worker and Web changes. The storage Worker advertises recovery in the destination review. Reap expired records through the normal storage sweep and test deletion after member departure. Progress slots hold entry numbers and server references. Keep them out of logs and exports. Forgetting a receipt must leave existing files and quota reservations intact. A rollback needs a compatible storage Worker until existing recovery windows close.

Migration 0086 adds temporary checks for cited uploads. Apply the migration and deploy the storage Worker before enabling the new save UI. The upload row binds source IDs, versions, caption edits and a scoped session digest. Successful completion and cancellation clear that field. A reviewed upload with citations cannot be resumed from a different session. The ordinary transfer policy is unchanged.

Migration 0085 adds an edit identifier to each saved caption track. Existing tracks use a reserved value until the next edit. After applying the migration, deploy the Files and Web Workers together. Older open tabs must reload before updating or deleting captions. The Worker rejects edits that omit the identifier.

Migration 0084 adds a partial index for the preview queue. Each scheduled sweep can renew two old Office maps. Existing results remain readable while the new Worker is rolling out. The Worker reads both original tuples and grouped addresses. Only a current, visible revision can supply a location. The last preview deletion also removes its map.

The new Office extractor considers up to 524,288 UTF-16 code units. The workspace indexes at most 512 KiB of their UTF-8 text. Position maps cover up to 150,000 cells. XML part size, total expansion and node limits apply independently. A cell outside the preview grid may still appear in a search result. A password-protected package requires local unlocking and its decrypted text never joins this index.

## Desktop access

See [computer folders](../specs/files-sync.md) for read-only WebDAV and the separate reviewed sync workflow. Keep native requests on the exact HTTPS app origin. Forward Basic authorization, OPTIONS, PROPFIND, HEAD, GET, Depth, range and conditional headers to Web without caching or rewriting paths. Exclude the entire `/api/files-desktop/*` path, authorization, request bodies and setup responses from request logs, analytics, tracing and error reports. Paths can contain private filenames.

Set `FILES_DESKTOP=off` before preparing a production configuration to disable this route in Web. Leave it unset to permit personal connections and workspace opt-in. Blocking the route suspends reads. Existing credentials may work again until expiry if the route is re-enabled. For permanent revocation, turn desktop access off in the workspace before restoring the route. In staging, test an independent client, scope restrictions, a partial read, workspace revocation and sign-out. Check native client cache and credential removal separately.

## Private inspection services

Check the [private processor templates, concurrency, rollout and rollback](files-processors.md) before enabling a service.

Use the name of a private Worker with no public routes for `FILES_SCANNER_SERVICE`. The service receives `POST /scan` with the raw object and `x-files-length`. Return JSON `{"verdict":"clean","bytes":123}` only after reading and scanning all 123 bytes, or `{"verdict":"blocked"}` for a positive result. Incomplete reads, timeouts, scan limits and engine errors must fail closed. The production Worker holds unverified upload-link submissions in quarantine. The requester can retry or discard from Storage. Local test-signature and executable checks alone do not provide production malware detection.

The [reference scanner](../../apps/drive/scanner/README.md) uses isolated ClamAV. Its default 512 MiB ceiling is visible before upload. Keep signatures current and test both healthy and unavailable inspection. `FILES_SCAN_LIMIT_MIB` and `FILES_PREVIEW_SCAN_LIMIT_MIB` configure lower limits or a higher cap for a separately proven engine. Authenticated uploads also require a managed verdict in production.

Optional `FILES_RENDERER_SERVICE` enables [page rendering and video data saver](../../apps/drive/processor/README.md). Optional `FILES_OCR_SERVICE` receives raw images or PDFs at `POST /text` and returns UTF-8 text. Bind only services approved for the workspace's data. Limit CPU, memory and decompression, keep signatures up to date, and never log object bodies or recognized text. The bindings omit names, IDs and credentials. Use `FILES_PREVIEW_SCANNER_SERVICE` and `FILES_PREVIEW_OCR_SERVICE` for isolated test services. Verify a clean file, a test signature, a partial read, an unavailable scanner, retry and discard before enabling external submissions.

```sh
pnpm --filter @admetos/drive exec wrangler whoami
pnpm --filter @admetos/drive files:config --discover --write
```

The three generated `wrangler.files.production.local.toml` files live next to the checked-in configs in `apps/drive`, `apps/accounts` and `apps/web`. They are ignored by Git. If a template or target changes, review and retire its generated local file before regenerating.

For the isolated storage preview, use `--preview` and either discovery or `FILES_PREVIEW_D1_ID`. This creates only `apps/drive/wrangler.files.preview.local.toml`. Pass `--env preview` on every Wrangler command using it. The Web and Accounts templates in this tree target production. For end-to-end staging deploy them only with separately configured nonproduction clients, workers, domains, service bindings and databases. Never deploy the e2e fixtures.

```sh
pnpm --filter @admetos/drive files:config --preview --discover --write
pnpm --filter @admetos/drive exec wrangler d1 migrations list DB --remote --config wrangler.files.preview.local.toml --env preview
pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config wrangler.files.preview.local.toml --env preview
```

The [optional object detector](../../apps/drive/vision/README.md) works independently of OCR. Bind `FILES_VISION_SERVICE` or `FILES_PREVIEW_VISION_SERVICE` to its private Worker. Include each configured private service name in the health check environment. The check rejects missing expectations, unexpected target names and a processor shared between preview and production when both names are supplied. Review the services' own routes and logs separately.

## Runtime secrets

Configure secrets in the target environment through the normal secret manager or Wrangler's interactive secret input. The config generator handles public identifiers only.

| Worker | Configuration |
| --- | --- |
| Files storage | A stable, independent `DRIVE_URL_SECRET` of at least 32 random bytes encoded as base64. Without this secret or R2 the Worker refuses storage operations. Never enable `DRIVE_ALLOW_MEMORY` in a deployment. |
| Metering and events | Configure `DRIVE_CLIENT_ID`, `DRIVE_CLIENT_SECRET`, `BILLING_URL` and `EVENTS_URL` with the existing authorized service client. Verify storage metering and event publication before enabling paid use. |
| Admetos Web | Existing `SESSION_KEY` and `CLIENT_SECRET`, plus the registered client ID, Accounts issuer and Web app origin. Keep session and upload handle keys stable through rollouts. |
| Optional Web Push | Set `FILES_PUSH_PUBLIC_KEY`, `FILES_PUSH_PRIVATE_KEY` and `FILES_PUSH_SUBJECT` together on Web. See [device alerts](#device-alerts). |
| Accounts | The current Accounts deployment's signing, authentication, event and database configuration. Files needs no new Accounts secret. |
| Optional services | Cloudflare Images for generated thumbnails. The installed vector search bindings and model for semantic search. Neither is required for basic uploads, metadata, full-text lookup or local readers. |

## Device alerts

Provide a Web Push VAPID P-256 key pair suitable for the production app origin. Use unpadded base64url for the 65-byte uncompressed public point and the 32-byte private value. The subject is a monitored `mailto:` contact. Use the existing secret manager for all three. Set `FILES_VERIFY_PUSH=1` in the operator shell to require all three bindings during the production health check. Partial configuration is always rejected by the check.

1. On an approved test account open **Files → Notifications → Device alerts** in a supported secure browser. On an iPhone or iPad, add Admetos to the Home Screen and open it there. Choose topics, allow notifications and confirm the expiry. For key rotation or cleared browser state, reconnect from this panel.
2. Select **Send test now**. The service sends only an encrypted opaque ticket and a test flag to the saved browser subscription. A successful provider response confirms acceptance. The panel separately checks this browser’s visible notification for the matching ticket for up to 12 seconds where supported. That receipt stays on the device. If it is unavailable, check device settings and the notification center. Test actions can bypass quiet hours and are limited to one per 15 minutes and three per day for the session.
3. Open the test notification. It should lead to the enrolled workspace inbox in the current signed-in session. Then create a real request in the test workspace and verify its generic lock-screen alert, destination and access. Confirm opt-out, expiration and sign-out. Standard alerts check every 15 minutes and can combine activity. Tests have a separate notification tag and rate limit.
4. The local suite uses a simulated provider. It checks encrypted requests and actual Chromium service-worker delivery separately. Check real push services, platform permissions and app installation on approved devices before announcing delivery support.

## Optional guest access by email code

Files can authorize someone without an Admetos account to view and download a **single clean file** on a pending viewer invitation. A public link has a different audience. The guest must prove control of the invited address. No guest receives a workspace credential, document history or folder access.

1. Apply migrations through `0082_visitor_throttle.sql` or later. Keep the public Files origin on HTTPS with a dedicated hostname. Use the configured `PUBLIC_URL`, or set `FILES_VISITOR_ORIGIN` to the exact HTTPS origin without a path or trailing slash. Route `/visit/*` on that host to the same Files Worker. Never cache those routes or log forms, cookies, query parameters or mail bodies. Test same-origin form submissions and byte ranges at the edge.
2. Set `FILES_VISITOR_SECRET` in the Worker secret manager to a new random 32-byte key encoded as base64. Use independent keys per environment. Rotation invalidates browser grants and challenges. The existing signing key also provides a keyed match for new sender blocks. Before rotating that key, turn off visitor codes and review blocked recipient matches.
3. Select one transactional sender. For a private service, give the config generator `FILES_VISITOR_MAIL_SERVICE` or `FILES_PREVIEW_VISITOR_MAIL_SERVICE`. Supply a dedicated Worker with a private fetch binding accepting POST at `https://files-mail.internal/code`. Its JSON contains `to`, `subject` and `text`. Restrict it to authorized callers and return 2xx only when accepted for delivery. Alternatively configure the secret pair `FILES_VISITOR_POSTMARK_TOKEN` and `FILES_VISITOR_FROM` for a verified Postmark sender and its outbound stream. Each verification request uses a fixed template with tracking disabled. No file content, filename, invitation URL or inviter message goes to the sender. Review the processor’s location, logging and retention before enabling delivery. Files disables this feature for jurisdiction-specific storage.
4. Use a controlled mailbox in the intended environment. Open **Shared with me → Sharing policy** and allow email codes. In **Share** on one test file, choose **Invite an account or guest by email**, keep Viewer, enable guest access and review the audience. Copy the link manually. Ask for the code on that page and enter it in the same browser. Check preview and download, then turn off email codes for the invitation and retry both. Also check that a revoked link and the old code fail after the setting is enabled again. No live tests run as part of local development.

Each code expires in ten minutes or after five attempts. Deliveries are at least one minute apart on an invitation. Hourly caps are four per invitation, eight per address, twenty per inviter and eighty per workspace. Failed requests give the same answer as a successful request to prevent address discovery. A visit lasts at most 30 minutes. A new verification replaces the prior visit to that invitation. Replacing or moving a file requires verification again. Changing role or expiry, account acceptance, quarantine, revocation or disabling the policy ends code access. It ends after seven days at the latest even if the account invitation lasts longer. Previously delivered bytes cannot be recalled.

## Migration and release

Before any remote change, confirm the release branch against concurrent Admetos work, active environment and current migration history. Take a D1 recovery bookmark or equivalent backup. Follow the existing [pending migrations runbook](pending-migrations.md) for other services. This feature adds no Accounts schema change.

From `platform/`, build and check the release bundles. A dry run checks packaging and bindings. It does not contact R2 or prove remote authorization.

```sh
pnpm build:packages
pnpm --filter @admetos/web build
cfg=wrangler.files.production.local.toml
pnpm --filter @admetos/drive exec wrangler d1 migrations list DB --remote --config "$cfg"
pnpm --filter @admetos/drive exec wrangler deploy --dry-run --config "$cfg"
pnpm --filter @admetos/accounts exec wrangler deploy --dry-run --config "$cfg"
pnpm --filter @admetos/web exec wrangler deploy --dry-run --config "$cfg"
```

For an approved production release, apply **all** reviewed pending storage migrations in order, then publish the compatible Accounts Worker, storage, Collab and Web in that order. Accounts retains the previous product lookup during the transition. The new bindings need the `FilesIdentity` and `FilesAuthority` entrypoints in Accounts. Preview uses only the matching preview Accounts service. Keep Collab’s existing database and deployment settings, apply its reviewed pending migrations and rebuild its package for the current file room checks. Keep existing unrelated services and secrets configured. Install or publish updated SDK packages through the normal Admetos package release when an external product is ready to use them.

```sh
pnpm --filter @admetos/drive exec wrangler d1 migrations apply DB --remote --config "$cfg"
pnpm --filter @admetos/drive exec wrangler d1 migrations list DB --remote --config "$cfg"
pnpm --filter @admetos/accounts exec wrangler deploy --config "$cfg"
pnpm --filter @admetos/drive exec wrangler deploy --config "$cfg"
# Release the matching Collab build using the existing Collab procedure before Web.
pnpm --filter @admetos/web exec wrangler deploy --config "$cfg"
```

## Verify the actual account

Re-register existing [linked products](../specs/files-products.md#connect-an-installed-product-server) that use `drive:app` through the normal operator flow. Confirm scope approval in a test workspace. Check a second member, a personal workspace and two teams. Confirm another tab opened before the switch cannot create an item in the new workspace. Verify that removal hides file discussions and an old product token cannot reopen an attachment after uninstall.

Start with [deployment checks, daily settlement and recovery](files-recovery.md). Run the checks against the same environment as the approved release.

1. Check `/healthz` on the selected storage host, then sign in to Web and open `/files`. Confirm the workspace name, quota and bytes correspond to the intended account. A healthy HTTP endpoint alone does not validate storage.
2. The optional [two-session storage check](../testing/files-proof.md) automates the byte and accounting checks for a dedicated production test team. For a manual check, in a disposable private folder upload a unique text sample and a file over 8 MiB. Reopen from a new session, download and compare both originals. Verify a middle video seek returns 206. Check reserved bytes return to baseline after completion.
3. Use a second test member to verify the private folder is unavailable, grant read access and revoke it. Confirm a new read fails. Check the app picker with an installed test client and then after removing the grant.
4. Trash and restore the samples. Delete only the approved test samples permanently. Check the quota, audit events, scheduled cleanup and billing outbox. Allow for deduplicated objects, retained versions, daily peak charging and queued deletions.

## Rollback

Roll back Web before storage. Keep the compatible Accounts entrypoints until all dependent Workers have been rolled back. Keep a compatible storage Worker running until pending deletion, cleanup and multipart jobs have completed. The new tables, columns and guard views can remain in place. Do not restore an old D1 snapshot against a newer bucket or drop the queue tables as a routine rollback. A confirmed permanent delete can already have reclaimed its R2 bytes. If recovery is required, reconcile metadata with the corresponding object backups before reopening writes.
