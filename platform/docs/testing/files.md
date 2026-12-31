# Testing Files

To open a disposable sample workspace, follow [Try Files inside Admetos](files-session.md#try-files-inside-admetos).

For the joined Accounts, Web, Files and Collab browser flow, see [Signing in to Files](files-session.md).

For browser, keyboard and accessibility checks, see [Navigating Files](files-navigation.md).
For concurrency, latency and operation counts see [Files performance](files-performance.md).

For tested library sizes, action limits, timing and access checks, see [Planning a Files library](files-scale.md).

Run from `platform/` in a full Admetos checkout with Node 24 and pnpm 10.28.0. The Web build calls `../scripts/sync-jiggicons.mjs`. The browser scenarios need Chromium, Python 3 for independent TAR fixtures, and OpenSSL with `req -addext` for an ephemeral loopback certificate. Use a system installation, set `CHROMIUM_PATH`, or install the browser used by Playwright.

```sh
pnpm install --frozen-lockfile
# Only when a compatible Chromium installation is missing
pnpm --filter @admetos/e2e exec playwright-core install chromium
pnpm --filter @admetos/e2e files
# Optional, with about 1 GiB of additional temporary disk space
FILES_TEST_LARGE=1 pnpm --filter @admetos/e2e files
# Optional full 5 GiB boundary instead. Allow at least 7 GiB of temporary space and extra time.
FILES_TEST_LARGE=max pnpm --filter @admetos/e2e files
```

To keep local D1 and R2 data on a separate volume, set `FILES_TEST_STATE_DIR` to an existing writable directory, preferably an absolute path. The runner creates and removes a unique temporary subdirectory there. Browser profiles still use the system temporary directory.

The command needs loopback port 8794. It refuses to target an existing service. It builds the packages and SPA, runs the Accounts integration test, applies migrations to a new temporary D1 database, and starts two local Workers with a real Cloudflare service binding and local R2. It stops the workers and removes its temporary data on exit. It performs no deployment and needs no cloud credentials.

## Panel changes

Read the [panel guide](../design/files-panel.md) for state ownership, the request path and the JavaScript budget. After the frozen install, run these from `platform/`.

```sh
pnpm build:packages
pnpm --filter @admetos/web typecheck
pnpm --filter @admetos/web exec vitest run test/files test/drive test/guards
pnpm --filter @admetos/e2e files:panel
```

The [Web production build test](../../apps/web/test/tuning-bundle.test.ts) checks this budget in the normal unit suite. The panel profile builds the Web bundle and checks the incremental Files route against the same 180 KiB gzip budget. It applies the local D1 migrations, starts the loopback Workers and runs the same cold preview, selection, keyboard, touch, box selection, folder drag and accessibility scenarios as the full release process. Use `FILES_TEST_SELECTION=large` to include the large selection scenario. To save screenshots, set `FILES_CAPTURE_DIR` to a writable directory.

Keep port 8794 free. Run the focused and full browser profiles one at a time. The panel profile skips sign-in integration, recovery, transfers, readers and product workflows. Run the full suite before release.

The focused profile defaults to Chromium. To exercise a different engine, install its Playwright binary and system libraries on the test host. Each command below needs only its selected browser. The full release and transfer profiles also require Chromium for native file handles and network controls.

```sh
pnpm --filter @admetos/e2e exec playwright-core install firefox webkit
FILES_ENGINE=firefox pnpm --filter @admetos/e2e files:panel
FILES_ENGINE=webkit pnpm --filter @admetos/e2e files:panel
```

See [Navigating Files](files-navigation.md#automated-checks) for what is measured and what to check on real devices.

## Gateway changes

The [gateway guide](../design/files-gateway.md) maps requests to handlers. From `platform/` after building packages, run

```sh
pnpm --filter @admetos/web typecheck
pnpm --filter @admetos/web exec vitest run test/files-architecture test/files-http test/worker-drive test/worker-file-push
```

The [import checks](../../apps/web/test/files-architecture.test.ts) cover local Worker dependencies including type-only references. The [transport checks](../../apps/web/test/files-http.test.ts) pair browser commands with Worker paths and byte limits. The [request tests](../../apps/web/test/worker-drive.test.ts) exercise the real entry point with test bindings, including workspace changes, dropped sessions, sealed handles, public link limits, malformed URLs and overflowing streams. Use the full browser flow to check workerd RPC, D1 and R2 together.

## Cold transfer recovery

For changes to reservations, part acknowledgements or upload receipts, run the [transfer profile](../../e2e/files/large.mjs) from `platform/` with Node 24, Chromium and the frozen install. Keep port 8794 free. Run one Files profile at a time.

```sh
pnpm --filter @admetos/e2e files:transfers
# Optional 5 GiB run. Allow at least 7 GiB of free working space.
FILES_TEST_LARGE=max pnpm --filter @admetos/e2e files:transfers
```

This profile builds Web, checks its bundle, migrates local stores, exercises the Web and service APIs, then restores an independent local snapshot. It sends 33 parts by default or 640 in maximum mode. A part near the middle is deliberately missing when the Workers restart. Check the exact receipt list, refusal of premature completion, the full reservation and the other account’s denial. Send just the missing part and continue. A second restart after publication tests ranges, cancellation, the complete digest, access controls and reclamation. The profile skips other browser workflows. Run the complete suite before release.

## Service boundaries and recovery

Use this smaller suite when reviewing a Files change. It runs locally with Node, SQLite and the memory object store. No provider credentials are needed. From `platform/` after the frozen install, run

```sh
pnpm build:packages
pnpm --filter @admetos/drive typecheck
pnpm --filter @admetos/drive test:boundaries
pnpm --filter @admetos/e2e exec vitest run test/files-tools.test.ts
```

The [offline tool checks](../../e2e/test/files-tools.test.ts) also run in the normal workspace test suite. They load the dependency map and the release fixtures as separate Node processes without account credentials. For a standalone report, run `node e2e/files/health.mjs`. It uses synthetic resources and a fresh local database.

| Change under review | Failure the focused suite reproduces |
| --- | --- |
| [Service boundaries](../design/files.md) | Import cycles, feature imports in core or access, publication reached from an unexpected caller, missing engineering links and mismatched team roles |
| [Request bodies](../design/files-uploads.md#bound-each-request) | Byte overflow without a length header, oversized multibyte input, early cancellation, existing part preserved and valid retry |
| [Completed receipts](../design/files-uploads.md#replay-a-receipt) | Lost response, nested move, lost membership, revoked share, later revision and a ticket expiring during an authority check |
| [Reservation and storage](../design/files-uploads.md#1-reserve-once) | Lost D1 reply before or after commit, abandoned multipart handle, late single-part PUT, missing object, incorrect ETag and interrupted R2 metadata read |
| [Inspection and publication](../design/files-uploads.md#3-claim-completion-and-inspect) | Stale scan result, incomplete manifest, changed destination and overlapping replacements that race with indexing or event creation |
| [Retention and cleanup](../design/files-uploads.md#5-finish-derived-work) | Lost pruning work, concurrent manual deletion, failed object and index cleanup, an old receipt acknowledging a newer request, retries during a second cron invocation |
| [Migration and operations](../runbooks/files-recovery.md#investigate-a-cleanup-backlog) | Upgrade with pending work, missing multipart expiration, mixed resource targets, stalled first attempts, expired holds, redacted queue reports and incorrect ledger totals |

For a new race test, use [`world()`](../../apps/drive/test/harness.ts) and move its clock explicitly. [`interceptBatch`](../../apps/drive/test/d1.ts) intercepts one matching transaction and disarms before running the callback. Throw before `commit()` to simulate a rejected write. Call `await commit()` and then throw to simulate a lost reply. Use a second actor or a deferred storage operation for interleavings. Assert file identity, version, usage, audit, outbox and remaining cleanup work before and after `sweep`. Avoid wall-clock waits.

Before release run `pnpm --filter @admetos/drive test` and the joined browser suite above. The [Cloudflare account proof](files-proof.md) is a separate step. Local D1, memory storage and offline account fixtures cannot establish production access or retention settings.

### Check transfer interleavings

Run both bounded models from `platform/` after changing the protocol. Use Java 11 or later. The [model runner](../../specs/tla/README.md) checks a pinned jar and accepts a local copy through `TLA2TOOLS`.

```sh
bash specs/tla/run.sh FilesPublication
bash specs/tla/run.sh FilesReclamation
```

The [publication model](../../specs/tla/README.md#files-publication) checks the part identity, owner and ledger. The [cleanup model](../../specs/tla/README.md#files-reclamation) checks late arrivals and old replies. A successful run includes counterexamples to the intentionally weakened configurations. If a counterexample disappears, confirm that the model still reaches the race. Translate a failing trace into a controlled Worker test before changing the implementation. These models check the stated assumptions in a small state space. They do not execute SQL or exercise the deployed storage provider.

## What each check exercises

| Check | Coverage |
| --- | --- |
| [Bundle](../../e2e/files/bundle.ts) and [cold preview](../../e2e/files/panel-loading.mjs) | The shell and Files keep optional views lazy. Block the production viewer asset, dismiss, reopen and retry while still blocked. Restore the network and retry in the same document. Check the folder, selection, focus and reuse of the loaded module. |
| `e2e/files/signed-session.mjs` | Actual Accounts email-code and password sign-in, Workspace switch, independent browser sessions, private uploads, scanner errors, D1/R2 digests, role changes, Collab, product grants, cold restart and sign-out on the local Worker stack. |
| `e2e/files/local-review.mjs --built --check` | Two disposable .test accounts, normal uploads and usage, access before and after sharing, session boundaries and the editable DOCX, XLSX and PPTX samples. |
| `e2e/files/session-editor.mjs` | Registered local editor, isolated TLS product session, cross-account refusal, revision conflicts, pinned reads, exact bytes for 13 formats, grant reuse, preview revocation and return to the same folder. |
| `e2e/test/files.test.ts` | In-process Accounts, OAuth, Web session vault, Files, product SDK and Collab on local test stores. Exercises personal and two team contexts, role changes, removal, signed app access, individual revocation, comments, native reads, uninstall and logout. |
| `e2e/test/files-candor.ts` | Signed app delivery to Candor. With `FILES_APP_BROWSER=1` the built Web UI opens a loopback-only TLS receiver. Chromium sends real cookies and same-origin headers. Checks cancellation, review, submission, original privacy and removal. |
| `e2e/files/smoke.mjs` | Real workerd Web routes, service RPC, quota, reservations, multipart resume, R2 reads, ranges, workspace and private permissions, grants, search, blocked uploads, revision conflicts, bulk undo and permanent deletion. |
| `e2e/files/imports.mjs`, `e2e/files/import-stream.mjs` | Takeout dry run, duplicates, owner hints, shortcuts and private receipts. With `FILES_TEST_LARGE=1` or `max`, import a compressed video over 96 MiB, pause during part three, resume without sending any part twice, compare the entire stored file with the original and play it. |
| `e2e/files/large.mjs` | Optional boundary checks. Reserve two 5 GiB uploads, reject one byte over the quota and file limits, then send either 256 MiB plus 313 bytes in 33 parts or exactly 5 GiB in 640 parts. Restart with a gap in the part list, resume, complete twice, restart the Workers again, seek across an R2 part boundary (4 GiB in the full test), cancel a preview, check the complete stream against its SHA-256 digest, trash, delete and verify storage reclamation. |
| `e2e/files/workspaces.mjs` | Workspace chooser, personal and team destinations, return link, mismatched tab, stale write and membership loss. Includes six accessibility checks. |
| `apps/accounts/test/files-authority.test.ts` | Live session, agent and app checks, scope limits, resource linkage, active installations and separation of personal OAuth from server credentials. |
| `e2e/files/offline.mjs`, `e2e/files/offline-batch.mjs`, `e2e/files/offline-office.mjs`, `e2e/files/offline-members.mjs` | Encrypted tab copies, nested folder review, 43-file filtering and limits, interrupted downloads, permission changes, disconnected reads of archives, nested previews, code and static HTML without fetching scripts, queued Office and PDF edits, conflicts and sign-out. |
| `e2e/files/health.mjs` | Offline Worker, D1 and R2 configuration checks with rejected resource, routing, privacy, access, migration and accounting faults. Pause work before its first attempt, during a claim and during backoff. Only overdue work or repeated failures should raise a cleanup alert. The [inventory checks](../runbooks/files-recovery.md#reconcile-the-private-bucket) also cover deduplication, archived versions, mismatches, truncation, read limits and a changing listing. |
| `e2e/test/files-settlement.test.ts`, `apps/drive/test/settlement.test.ts` | OAuth, test ledger, receipt checks, interrupted responses, workspace fairness, billing holds, ordered events and retry after a lost reply. |
| `e2e/files/time-recovery.mjs` and `recovery-clock.mjs` | Selected restore, lock skip, undo after reload, protection for later edits and precise local instants in both one-hour and half-hour clock changes. |
| `e2e/files/code.mjs` | Create a typed snippet, indent and outdent lines, move focus, search for literal punctuation, replace and undo, wrap, jump, save, verify both versions byte for byte and inspect narrow and dark layouts. |
| `e2e/files/restore.mjs` | Isolated D1 and R2 restore with checksums, damaged-copy detection, consistency validation, revisions, revoked access, pending transfers and last-copy deletion. See the [recovery guide](../runbooks/files-recovery.md). |
| `e2e/files/storage-meter.mjs` | Compare displayed bytes and full-quota percentages with local R2 storage across a copy, a revision, Trash and a reservation. Check stale totals, role boundaries, accessibility and three display widths. |
| `e2e/files/costs.mjs` | Account limits, admin-only daily history, sample charge details, CSV export, narrow displays, quota refusal and reservation release. |
| `e2e/files/sheet-view.mjs` | Personal filters and sorts, address and pointer selection, keyboard ranges across pages, original comment positions, clipboard controls, small screens, unchanged source bytes and switching worksheets. |
| `e2e/files/sheet-edit.mjs` | Undo and redo, rectangular paste, filling, find and replace, row and column changes across pages, a phone toolbar and exact original and edited CSV and TSV bytes. |
| `e2e/files/run.mjs` | Persistence through a full local runtime restart for an existing object and a pending upload. |
| `e2e/files/box-select.mjs` | Rectangle selection in grid and list views, adding, toggling, keyboard continuation, focus, cancellation and edge scrolling. |
| `e2e/files/drag-folders.mjs` | Native drag to rows, breadcrumbs and a sixth-level sidebar destination, hover expansion, moving a selection, undo, cancellation and cross-library copy review. Checks that the operating system receives no file metadata and that unrelated drops cannot request a move. |
| `apps/drive/test/relocation.test.ts`, `reviewed-copy.test.ts` | File and folder moves to a parent or root, 30-minute session reviews, guard failure immediately before the write, restricted Undo and a new reader on a freshly copied subfolder. |
| `e2e/files/local-edit.mjs` | Edit a checked-out workbook in place with native browser file handles. Chromium uses OPFS in place of the OS picker. Checks changed files, cancellation, audience, read-back and both version payloads. |
| `e2e/files/desktop.mjs`, `desktop-ui.mjs` | Read-only desktop connections, temporary credentials, membership, folder boundaries, ranges, XML, workspace policy, mobile layout and revocation. Set `FILES_RCLONE` to a trusted local rclone binary for an independent recursive listing and two byte comparisons. Tests use an isolated loopback connection without reading or writing a personal rclone configuration. |
| `e2e/files/browser.mjs` | Built shell, legacy route, folders, formatting and undo, spreadsheet sorting, versions and restoration, advanced search, ZIP, navigation while uploading, conflicts across two tabs, quota changes, deletion, two-window product picker, app trash, copy destinations, mixed downloads and saved display preferences. |
| `e2e/files/caption-stamp.mjs` | Two tabs open an audio transcript. One deletes and recreates the track, the stale editor retains its draft and a link to the earlier captions warns and seeks to the correct time. WebVTT export checks the track and delivery rules again. The optional renderer test in `conversion.mjs` also changes copy permission with a Word layout open. |
| `e2e/files/home.mjs` | Recent folder colors, Home previews and locations, synced List and Grid controls, keyboard return, dismissal and reappearance, private authorization, icon-only request counts, narrow screens and automated accessibility checks. |
| `e2e/files/photo-decoder.mjs` | Optional private image renderer test. Simulate a browser without native HEIC and TIFF support. Check first-page dimensions, a compressed PSD composite, slideshow, side panel, narrow reader, untouched PNG, original downloads and access loss. The independent `python3 e2e/files/check-psd.py` test covers uncompressed, PackBits and ZIP planes, 16-bit data, skipped layers, truncation and size limits. See the [processor setup](../../apps/drive/processor/README.md). |
| `e2e/files/appearance.mjs` | Per-person view settings, column swaps, folder placement, preview requests, icon-only browsing, search and Trash location links, reload, renaming, responsive layout and accessibility checks. |
| `e2e/files/side-reader.mjs` | List and preview side by side, switching files, updated version notice, no Recent changes, role changes, restricted previews, permission loss and a pinned new tab. |
| `e2e/files/text-sections.mjs`, `find-long.mjs` | Staged text indexing and precise version links. Search beyond the index, validate range sizes, pause, resume, move between matches, and revoke access during a read. |
| `e2e/files/search-locations.mjs`, `dense-cells.mjs` | Search and Ask Files return exact slide, page, paragraph and cell positions. A dense workbook exercises a hit after 45,600 preceding cells. The phone checks cover OpenDocument repeats. |
| `e2e/files/save-excerpts.mjs` | Inspect a saved note and check its original link, literal formatting, same-name replacement, a changed folder audience, permission loss and reservations. The signed session also checks the same note in R2 after a restart. |
| `e2e/files/picker.mjs` | Mixed file types, single selection, current and writable folders, version pinning, grant revocation, policy changes before confirmation and cross-window delivery. Run all three engines. The Chromium checks include normal, dark and narrow picker contrast. |
| `e2e/files/tab-clipboard.mjs` | Different people and sign-ins in one browser context, late tab discovery, sealed references, reviewed copy, mobile shortcut, cut, stale revision and a canceled pending request. |
| `e2e/files/paste.mjs` | Paste an image, check local pixels, rename, cancel, exclude device files, review duplicates, change the destination and verify permissions. Repeat in the embedded Chat picker without posting a message. |
| `e2e/files/picker-upload.mjs` | Device selection and drops in the embedded picker, same-name protection, private upload, changed source, in-app answer, cancellation, pause and resume, narrow layouts and personal account routing. |
| `e2e/files/compare-sources.mjs` | Compare multiple versions, verify exact passages and date and money links, narrow by topic or source on a phone, hand off in the same tab and drop changed or revoked results. The signed-session check exercises Files in Chat through real local Accounts and Collab. |
| `e2e/files/pdf-parts.mjs` | A 50 MiB PDF with widely separated page contents. Measure first-page bytes and exercise the outline, find, phone reader, cached-page revocation, wrong ranges and retry. |
| `e2e/files/packed.mjs` | Checks stored and compressed members in 7Z, RAR4, RAR5, bzip2 and XZ inside ZIP. Covers private extraction, a fresh offline tab, access loss, unsafe names, damaged data, protected files, a 320px phone and accessibility. See the [reproducible decoder build](../../apps/web/tools/file-archives/README.md). |
| `e2e/files/tar.mjs` | Use Python’s tarfile module and Node’s gzip to make independent fixtures. Read USTAR, GNU and PAX entries, check a damaged gzip, a blocked link and a zipped TAR, and extract a private folder with non-Latin names. |
| `e2e/files/zip-member.mjs` | The large transfer run saves a 25 MiB video from a ranged ZIP and a 32 MiB personal file from a small ZIP. It checks cancellation by keyboard with bytes in flight, name conflicts, quota, private playback, exact bytes, focus, workspace isolation, revoked access and CRC failure. |
| `e2e/files/zip-parts.mjs` | Read a 65 MiB ZIP by version with authenticated ranges, compare transferred bytes, revoke a cached nested entry on a public link, restrict copying, stop and retry private extraction from an earlier version. |
| `e2e/files/local-client.mjs` | The archive scenarios use the disposable owner's actual usage. If repeated tests cross the included allowance, check the selected bytes, rate and absence of upload requests before accepting the local cost review. The fixture requires the loopback test Worker. |
| `e2e/files/photos.mjs` | Play just the photos in the loaded order, pause, zoom, pan, rotate, loop, swipe, navigate thumbnails, large and small screens, deep link, changed version and revoked access. |
| `e2e/files/readers.mjs` | Search across worksheets, cell navigation, generated Office, OpenDocument, code, Markdown, TSV, PDF, archive, image and video fixtures, forward and backward seeks on a 12.8 MB silent audio sample, malformed and unknown files, personal copies and mobile layout. |
| `e2e/files/position-links.mjs`, `video-comments.mjs` and `deck.mjs` | Copy an exact playhead, slide, page and cell link. Check sorted source rows, manual copy, keyboard return, older versions, compact layouts and access loss. |
| `e2e/files/links.mjs` | Public read-only folder link, owner and guest sessions, private parent exclusion, range reads, media, download fidelity, no referrer or account calls, revocation and mobile layout. A synthetic HTTP-only cookie must never reach the Markdown parser script. Check its restricted policy and the dedicated public asset route. |
| `e2e/files/upload-network.mjs` and `transfer-meter.mjs` | Interrupt a multipart upload and lose a start response. Recover with one reservation. Shape upload bandwidth in Chromium, compare sent and confirmed bytes, pause and drain, dismiss batch cancellation by keyboard, resume, inspect four states for accessibility and compare four originals. |
| `e2e/files/inspection-retry.mjs` | On a dedicated scanner-enabled local fixture, interrupt a safety check after the last upload part. Retry from a fresh browser, block one sample, discard another and verify the exact bytes, storage totals and post-scan permissions of the one that passed. See the [scanner setup](../../apps/drive/scanner/README.md). |
| `e2e/files/folder-recovery.mjs` | Close the first page after one file finishes, two obtain reservations and three are waiting. Reject a changed source, review choices on a phone-sized screen, reuse exact paths, verify downloaded bytes and permissions, and check storage. The signed-session test repeats a takeover through a fresh Accounts login and a cold runtime restart. |
| `e2e/files/recovery-batch.mjs` | Select originals or a folder, ignore unrelated files, check manual choices and duplicates, stop a pending check, reject mismatched bytes and changed access, check actual stored content and reservation totals. Four accessibility scans cover Storage and the desktop and phone dialogs. |
| `e2e/files/recovery.mjs` | A new browser session recovers only its own upload, detects different bytes with the same name and size, sends only the missing part and releases a discarded reservation. |

Large-transfer tests extend a short generated WebM recording with an EBML Void element containing random bytes. The client streams the file with a bounded number of parts in flight. The local R2 emulator can read ahead on large objects, so allow additional memory and measure production latency separately.

The larger set of feature scenarios runs separately. Its local Worker fixture replaces identity, the directory and unrelated products. It accepts test identities only on loopback and is separate from all deployable configs. Virtual HTTPS origins in the browser exercise the opener and picker without sending requests to external products. The signed-session and Accounts tests cover sign-in and app installation logic. These checks do not exercise the live R2 bucket, external event delivery, production metering, licensed shell assets, Cloudflare Images or third-party clients.

With the local private renderer, `e2e/files/video-compatibility.mjs` generates two silent FFV1 videos in AVI and Matroska containers. It exercises the playback fallback, a narrow viewport, seeking, exact original downloads and a second reader whose access is revoked between seeing Play as MP4 and asking for a cached copy. `FILES_FFMPEG` can select the FFmpeg binary. The test uses Chromium by default and accepts `FILES_ENGINE=firefox` or `FILES_ENGINE=webkit` with the corresponding Playwright browser installed.

The optional [renderer tests](../../apps/drive/processor/README.md) include `e2e/files/quality.mjs`. They use FFmpeg and the browser decoder. A held read checks Auto without network hints. A separate estimate changes during playback. The test checks two smaller copies, a source that is already efficient, interrupted changes, keyboard focus, narrow screens, the original download and revoked access.

The [private processor instructions](../runbooks/files-processors.md) cover the optional image, video, OCR, Office, malware and transcription tests. The default run executes `e2e/files/processor-capacity.mjs` locally. It opens 20 concurrent reservations against the same SQLite Durable Object, restarts the runtime, checks independent services and repeats after releasing the slots.

`e2e/files/paste.mjs` uses a generated PNG and a private headless clipboard in Linux Chromium. The remaining browser checks send synthetic paste events carrying generated File objects. A canceled or deselected name must stay off the wire. The test never reads an existing clipboard.

`e2e/files/checked-download.mjs` replaces the native save picker with a file handle in an isolated Chromium profile. It interrupts the second range, resumes without fetching the first again, verifies the bytes on disk, checks cancellation and overwrite protection, alters an incoming byte and revokes access after the final range. It checks four accessibility states, including interruption and success at 320 pixels. The browser writes to its own test filesystem. Desktop OS save dialogs and platform-specific download screening still require device checks.

The second check, `e2e/files/device-download.mjs`, uses three separate Chromium processes and the same disposable profile. Only the test substitutes the pickers with handles into that profile. It saves two encrypted 8 MiB parts, interrupts the connection, restarts Chromium and expects one remaining 637-byte range. Reopening the complete set needs no content requests. After local damage it fetches just one range. It checks account isolation, revoked access, disk bytes, the versioned fallback link for blocked pickers, narrow screens and four accessibility states. For a real device, use an empty progress folder outside any synced area, close the browser mid-transfer, repeat the selection and compare the finished file with the original. Remove the test files afterward.

`e2e/files/integrity.mjs` uses a two-part file and a new, small revision. It compares against Node’s independent whole-file SHA-256, checks for unexpected uploads, changes one byte in a response, cancels a read, revokes access between a real read and verification, and exercises version history on a phone. `apps/web/test/storage-digest.test.ts` checks the empty, exact-part and partial-part cases against Web Crypto.

`e2e/files/epub.mjs` opens an original test publication with chapters stored out of order, remote references and Unicode text. It checks chapter order, keyboard navigation, text size, search across chapters and inside headings, version-specific reading position, privacy, a protected package, ZIP, phone displays and offline reading in Chromium.

`e2e/files/iwork.mjs` checks synthetic Pages, Numbers and Keynote packages. It verifies a two-page PDF, saved JPEG, spreadsheet search, mobile zoom, nested archive, offline page reading and withdrawal of access during a range read. It rejects disguised SVG content. This exercises embedded previews independently of Apple’s native applications.

`e2e/files/messages.mjs` opens a saved email with remote markup and an unsafe attachment path. It checks the rendered text, local Find, four accessibility states, attachment bytes, private extraction, nested message reading, offline preparation, a revoked grant and the absence of requests to the tracking origin.

`e2e/files/version-review.mjs` opens Storage with an owner and a member. It filters private revisions, distinguishes shared from unique bytes, opens the chosen version, keeps a milestone and deletes a different revision after confirmation. It verifies the current version, surviving copy, keyboard focus, revocation, narrow layouts and axe results in Chromium. The corresponding Worker tests cover an expired grant, literal search, limited folders and a page boundary between equal-sized revisions.

The member sharing check in `e2e/files/share-people.mjs` uses three local accounts. It covers keyboard selection, address lists, different roles, review expiry, changes during review, a 320-pixel layout, separate inboxes, revocation and accessibility. `apps/drive/test/share-people.test.ts` also interrupts the transaction between recipients and changes permissions, membership or the item before its final write. A rejected group update must leave no new grants, messages, audit events or outgoing events.

`e2e/files/vector.mjs` compares RGB pixels in a static SVG preview, checks local shape references, source recovery, the 320-pixel zoom controls and blocked external requests, then compares the untouched original attachment. The offline members test also opens drawings directly and from inside a ZIP after the connection is turned off.

`e2e/files/offline-media.mjs` disconnects the tab and tests a generated PNG, an Apple document thumbnail, three seconds of silence and a two-color silent video. It verifies the decoded frame after a seek, controls for rotation, zoom, speed and scene selection, navigation and downloads inside and outside an archive. The browser may use an in-memory data URL for media if it cannot read a local Blob. The web policy allows this for media while keeping the existing connection and script restrictions.

`e2e/files/notebook.mjs` opens a generated Jupyter notebook with 27 cells, a saved plot and an error. It checks paging, filtering, output visibility, source access, copy permissions, a narrow screen, a ZIP member and a cold disconnected preview. Scripts, widgets and external requests must stay inactive.

## Focused and regression tests

For a rolling upgrade, keep a copy of local D1 and R2 state and the same Web
session key. Start a multi-part upload on the earlier release and pause after
part one. Apply pending migrations and restart on the new release. In the
original signed-in tab, verify that status still shows the received part, only
send the missing part, complete twice and compare the downloaded checksum and
storage totals. Repeat on another copy with cancellation. Check that changing
workspace or user denies status, part, completion and cancellation. The
automated cases in `apps/drive/test/upgrade.test.ts` start on schemas 0008 and
0014 with an existing reader and an 8 MiB part. They verify the remaining 137
bytes, the full download, exact accounting and a share added during recovery.
The cases in `apps/drive/test/recovery.test.ts` and
`apps/web/test/worker-drive.test.ts` also cover revocation, expiry, a lost
response, an unavailable storage binding and rejection of earlier replacements.

Run `pnpm audit --prod --audit-level high` from `platform/`. The HTML, SVG and email readers use parse5 8.1.1 for GHSA-wp8c-jm64-5g84. The browser presentation exporter uses PptxGenJS 4.0.1, which declares image-size 1.x even though its browser build disables that dependency. The root pnpm override for this version selects image-size 2.0.3 for GHSA-5p2g-fcmc-qvqq and GHSA-w3rx-r6r6-pgpr. When upgrading PptxGenJS, review the override and check the exported slides and embedded images again.

```sh
pnpm --filter @admetos/drive test
pnpm --filter @admetos/web test
pnpm --filter @admetos/accounts exec vitest run test/setup.test.ts test/files-authority.test.ts
pnpm --filter @admetos/sdk exec vitest run test/files.test.ts
pnpm -r --no-bail --workspace-concurrency=2 typecheck
pnpm -r --no-bail --workspace-concurrency=1 test --testTimeout=30000 --maxWorkers=3
```

For live checks with disposable samples and the intended Admetos account, use the [Cloudflare rollout guide](../runbooks/files.md#verify-the-actual-account).
