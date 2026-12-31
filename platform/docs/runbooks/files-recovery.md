# Checking and recovering Admetos Files

Use this alongside the [Files release guide](files.md). Verify the intended Admetos workspace, Cloudflare account and environment with a second operator before working with paid data. Use a disposable workspace for the recovery drill. Keep the actual account separate.

## Check a deployment

Use the environment identifiers used by `files:config` and an operator shell with `CLOUDFLARE_ACCOUNT_ID` and a scoped `CLOUDFLARE_API_TOKEN`. The check reads Worker configurations and schedules, D1 metadata and query results, and R2 bucket settings. Use the narrowest available credentials and keep them out of shell history, screenshots and reports. The health command never lists objects or prints identifiers, raw API responses, file names or secret values.

From `platform/` choose the matching command.

```sh
pnpm --filter @admetos/drive files:health --preview
pnpm --filter @admetos/drive files:health --production
```

- Both environments check the intended D1 name and UUID, exact migration sequence, private R2 binding, disabled public access, empty custom domains, durable classes, Accounts directory, URL secret presence and five-minute schedule.
- Both environments read the bucket’s [lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) and [locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/). Use a token with permission to read them. Disabled rules and unrelated prefixes are ignored. An unreadable policy leaves the check incomplete.
- Production also checks the reverse service bindings from Web and Accounts, Web client and origin, Accounts database, Collab route, wallet and event secret names and mandatory scanner. Include all selected private inspection service names and the scan limit. Preview verifies the selected preview services. Include the same signed-off [location review](files-location.md) for a region-specific target.
- A pass verifies the configuration visible to the account API. Verify secrets with the actual services. Test authenticated sign-in, service routes, file contents, user permissions, third-party grants and wallet decisions separately. Test direct unauthenticated requests against the private processor hosts and confirm they cannot process or return content.

### Resolve a bucket warning

| Finding | Check before release |
| --- | --- |
| `r2_expires_files` | An enabled rule can delete originals, previews, drafts or rendered files independently of their database records. Preserve the inventory. Have the storage owner reconcile the rule with the affected records and required retention. |
| `r2_short_upload_window` | An abort setting on the original prefix could interrupt a resumable transfer. Verify that the age is at least 86,400 seconds. Seven days leaves additional time for cleanup. |
| `r2_no_multipart_expiry` | No enabled rule covers every multipart upload under `o/`. A Worker can stop after R2 allocates a handle and before D1 records it. Verify a bucket-wide or `o/` rule to abort **incomplete multipart uploads**. The standard seven-day window allows for resumable uploads. Keep object expiration disabled on Files data. |
| `r2_cleanup_lock` | A bucket lock overlaps a Files prefix. It can prevent cleanup of a discarded upload, a draft, a preview or a deleted version. Check its effective dates and scope with the retention owner. Keep required holds in place. |

The check reports only the type of conflict. Inspect the rule names and matching prefixes in your protected Cloudflare console. A lock on a different prefix, a change of storage class and a disabled expiration rule do not produce conflicts. The inventory can still gather evidence if these are the only issues. It returns an unsuccessful result and reports `policyIssues` alongside the counts. The signed-in write check stops before modifying any test data.

### Reconcile the database

Add `--reconcile` to check the Files database. This runs read-only SQL through the D1 query endpoint. It scans version, usage, reservation and history tables. Allow for query cost and schedule the scan away from heavy traffic. A timeout or an incomplete response leaves the check unresolved.

The output lists aggregate counts. One unique stored object should have one accounting owner, consistent bytes and one digest. Used bytes must match distinct objects and library totals. Open and completing transfers count as reservations alongside drafts. Library reservations cover uploads. The checker also flags missing current versions, quota conflicts, understated peaks, receipts attached to the wrong outcome, expired work older than 30 minutes, delayed events and older unsettled charges. The cleanup queue may be nonempty during normal activity. Repeat the check after a sweep and investigate any backlog that grows. This SQL check cannot inspect R2 bodies, unreferenced objects, an external ledger or a backup.

The optional [signed-in storage check](../testing/files-proof.md) creates two disposable files and compares their downloads with the precise D1 and R2 records. It runs separately from the read-only checks.

### Investigate a cleanup backlog

Run the read-only check for the target from `platform/`. Replace `--preview` with `--production` only for the production account. Use the release checkout that matches the deployed migrations.

```sh
pnpm --filter @admetos/drive files:health --preview --reconcile
```

| Aggregate | Interpretation |
| --- | --- |
| `cleanup_queue` and `cleanup_retries` | Pending original, preview and search deletions. The second number counts rows already claimed at least once, including work running now. |
| `deferred_put_checks` | Retired single-use keys with uncertain PUT outcomes. The first deletion may have already succeeded. The scheduled recheck is due after 24 hours. These jobs count toward `cleanup_queue` and carry no user quota. |
| `multipart_starts` | R2 handles waiting for a D1 reservation. Each gets five minutes before recovery may take it. A successful reservation removes its row immediately. |
| `multipart_queue` and `multipart_retries` | Aborts owed to R2 and the subset with at least one scheduled attempt. Cancelling a ticket releases its quota in D1 even while an abort is pending. |
| `stalled_cleanup` and `stalled_multipart` | Either count fails the check. A job has reached five attempts or is more than 30 minutes overdue. Age starts at the scheduled time for retries and deferred checks, or at enqueue time for immediate work. |
| `inspection_holds` | Uploads waiting for inspection. Some require an explicit decision in Storage. A hold by itself is normal. |
| `stalled_completions` | A first inspection or recheck has no claim time or a claim over 30 minutes old. Verify scanner latency and scheduler recovery. Do not resubmit the file. |
| `expired_transfers` | Open or completing tickets more than 30 minutes past expiry, including expired holds. Inspect scheduler errors and the reservation ledger. These counts can overlap with other signals. |

[Migration 0092](../../apps/drive/migrations/0092_recovery_age.sql) records the enqueue time in D1. For older rows the earliest known time is the migration itself. A new generation starts a new clock. An ignored duplicate keeps its original age. Allow for that first observation window when reviewing a rollout.

1. Compare two snapshots across a five-minute cron tick. Check `scheduled Files task failed` for `name=cleanup` and its `failures` array. Each entry gives the step, count and first error category for that step. A single failure can represent a batch. Billing and event delivery have their own outcomes.
2. For `objects` or `multipart`, verify R2 availability, account binding and locks. For `indexes` and `search`, check D1 and the optional semantic index. For `uploads` or `completions`, inspect the health of the scanner and metadata reads. An elevated `multipart_starts` count with stalled work can also indicate a missing cron.
3. Restore the dependency and let the normal scheduler retry. A claim sets the next eligible time before calling storage. The delays are 5, 10, 20, 40 and then 60 minutes, plus queue time. Confirm that subsequent counts decline. Investigate an increasing backlog even if no alert fired.
4. If counts keep rising, pause affected writes and compare a protected inventory against the [upload recovery rules](../design/files-uploads.md). Preserve holds. Never clear queue rows, mark parts complete, lower a retry time or delete a bucket prefix to make the check pass. Keep raw handles, SQL rows, names, links and error bodies out of incident tickets.

Exercise the same report offline with `node e2e/files/health.mjs`. It checks missing lifecycle coverage, deliberate queue delays and redaction against a migrated fixture.

## Reconcile the private bucket

Use `files:objects` for a release or recovery rehearsal that needs to account for every visible object. It checks the entire selected Files service across organizations. Obtain the appropriate access for that scope, including access to preserved data, and run from a trusted system in an approved processing location. Use a credential scoped to the deployment checks above and R2 object reads. Keep the output protected. It contains counts and checksums of inventories.

1. Let scheduled cleanup finish, then pause writers, processing, background jobs and releases. Use the environment of the service being checked. The command verifies its bindings, bucket privacy, schema and D1 accounting before accessing the inventory.
2. From `platform/`, start with metadata. For a production rehearsal use `--production` in place of `--preview`.

```sh
pnpm --filter @admetos/drive files:objects --preview
```

3. Review `originalBytes`, `uniqueOriginals`, `heldOnlyBytes` and pending transfers. Include request costs, any retrieval fees and the handling of protected contents. A full check reads all distinct immutable originals, including Trash, earlier and blocked versions, and held copies. Supply the approved maximum for the entire run in whole GiB. This example allows 10 GiB.

```sh
pnpm --filter @admetos/drive files:objects --preview --verify-bytes --max-gib=10
```

The command pages through D1 and [R2 object metadata](https://developers.cloudflare.com/api/r2/objects/methods/list/). It compares keys, expected lengths, accounting owners, revision references and held copies. A multiply referenced object counts once. Only originals without an active version count toward `heldOnlyBytes`. An unfinished transfer can reserve space without a completed R2 object. Drafts, prepared text, thumbnails and rendered copies have separate records. Thumbnails have an upper bound instead of a stored exact size. Reconcile abandoned multipart parts with the provider independently.

A mismatch during the first comparison or a library above the limit stops all content reads. With byte verification enabled the checker streams the [original bodies](https://developers.cloudflare.com/api/r2/objects/methods/get/) without writing them to disk. It verifies each D1 storage digest, using the ordered 8 MiB part digests for multipart uploads. Drafts, temporary data and derivatives receive metadata checks only. The tool paces requests and compares the listings again at the end. Allow two listings for metadata and three listings plus one request per original for byte verification.

Compare `catalogSha256` and, for full checks, `originalsSha256` between the original and restored deployment. The first covers original keys, sizes, storage digests and active and archived reference counts. The second covers keys, lengths and independent whole-object digests. Matching results cover object contents and counts. Check membership, file names, rights, retention and ledger state separately. The repeated inventory can detect changes during a check. A consistent backup still requires a coordinated recovery point.

A nonzero exit needs investigation. For a changed listing, incomplete response or throttling, pause writers, resolve the cause and repeat. For missing bodies, unexpected objects, checksum or size differences, preserve the evidence and check the protected inventory and backup. Review queued cleanup and outstanding scans before treating an item as unreferenced. The command never removes, repairs or republishes an object. Never clear a key just because it appears on a discrepancy report.

## Follow a charge

For the test workspace, record the baseline quota and balance, the UTC date, current bytes, reservations and today's peak. Use an approved test ledger. Exercise the included limit and one billable peak under the workspace cap. A day uses the peak of unique stored bytes over the included amount. Versions and trash still count. Reservations reduce capacity without creating a charge. The amount rounds down to a millionth of a dollar each day.

1. Let the day close and check **Storage → Storage costs → Daily history**. Expand the row or export the visible page. A pending estimate or refused payment is excluded from the confirmed total. Owners and administrators can inspect charges.
2. Match the receipt to the wallet's entry, date, quantity and amount. Each UTC workspace day uses a stable key of the form `drive.storage:<workspace>:<UTC date>`. Preserve both the key and original body on retry. The service uses the earlier description for pre-migration days.
3. Use the isolated integration test to interrupt replies after a debit. A lost response, mismatched receipt or authentication failure should stay pending. A retry must find one debit. A confirmed budget, per-action or balance refusal holds further uploads over the included amount. Reads, exports and cleanup remain available. Check that a later settled day clears the hold and earlier retries cannot override it.
4. Stop any further paid rollout on an unresolved difference. Preserve relevant timestamps and opaque ledger references in the protected incident record. Do not manually mark charges paid, remove holds in SQL or retry with a different key. Check the publisher for the same event id before and after a lost reply.

The scheduler bounds payment and publishing work, defers new calls after four minutes and lets existing calls finish. A claimed charge can be retried after its 15-minute lease expires. Cleanup, billing and publication run independently. Review failed jobs even if other jobs completed.

## Check a storage statement against Billing

An operator with authorized access to both services can compare one workspace over one to 31 consecutive, closed UTC days. Use the production environment of `files:health` with additional permission to read the deployed Billing Worker settings, Billing D1 identity and Billing records. Set `BILLING_D1_ID` to its own database UUID and `FILES_CHECK_WORKSPACE_ID` to the approved `org_` identifier through the operator environment. Check access and query costs first. Choose a period when the workspace had recorded usage and allow pending settlement to finish.

From `platform/`, replace both dates with the inclusive review period.

~~~sh
pnpm --filter @admetos/drive files:receipts --production --from=2026-01-01 --through=2026-01-03
~~~

This command only reads. It checks both Workers, database identities and migration lists. It runs fixed, parameterized queries twice, then checks the results stayed the same. No wallet binding or operator credential goes into the Files Worker. The report includes counts, matched micro-dollars, dates and reason codes. Keep those financial results in the approved operations record.

- The command independently calculates the version-one charge and decimal quantity from the daily peak. It checks the exact usage request key, body fingerprint, receipt, debit amount, attribution, description and any recorded reversals. Both free and refused days must have no debit. Refused amounts stay out of `matchedMicros`.
- Review `unconfirmedDebits` even if the matching total looks right. The check includes the ledger lines named by usage requests and extra Files storage debits for the same dates. A pending day with a wallet record can be a lost response. Follow the retry instructions above. A reversal needs separate review.
- The command exits unsuccessfully on unexpected or missing records, unsettled days, earlier statement formats, changed inputs, incorrect bindings or a difference. A missing day may reflect an idle or newly created workspace. It cannot establish a free day. Check the dates and coverage of the original service before retrying.
- This comparison covers recorded peaks and identifiable Files storage usage in the selected workspace. It does not recalculate historical peaks from R2, inspect unrelated charges or prove wallet solvency. A consistent test charge still requires an approved test ledger.

## Recover a consistent copy

A D1 bookmark alone cannot recover missing R2 objects. Know the approved backup region, retention, restore objectives and encryption-key owners. Keep an isolated, access-controlled copy of R2 data with checksums and matching database recovery points. Protect it with a separate recovery identity. Verify retention, erasure and hold policies on the backup itself.

1. Quiesce uploads, edits, removals, background jobs and external writers. Capture a D1 bookmark or consistent export and a matching inventory of version bytes and pending transfers. Preserve the release version, schema, content lengths and SHA-256 digests. Protect the manifest separately. Record unfinished multipart uploads and pending deliveries. Flush live editing sessions and capture their state or recover from their last durable revisions.
2. Restore into an isolated account or namespace with private buckets. Keep public links, logins, downstream delivery, paid jobs and scheduled deletion disabled. Preserve encryption and signature material through the secret manager. Do not import downtime credentials into a local fixture.
3. Verify the database, migration order and aggregate balances. Compare every referenced object, digest, immutable version and unique byte count against the manifest. Rebuild derived indexes and previews from verified sources. Test a multi-version document, a deduplicated file, large ranges and a retained object. Check multipart handles against the provider. Restart incomplete uploads with the original file if the provider cannot recover the old handle.
4. Compare current Accounts membership, installation revocations, held data, deletions and public-link revocations against the recovery point. Reapply subsequent restrictions and erasures before opening reads. Verify another user cannot read private data. Keep old session credentials and public links invalid when authority cannot be re-established.
5. Reconcile charge keys and event ids with the real ledger and publisher **before** resuming delivery. Verify no restored deletion queue can remove a surviving object. Finish the [two-session checks](files.md#verify-the-actual-account), record elapsed recovery time and observed data loss, and document approval for the cutover. Keep a rollback copy until validation and retention requirements are met.

## Repeat the local rehearsal

```sh
node e2e/files/health.mjs
pnpm --filter @admetos/e2e exec vitest run test/files-settlement.test.ts
pnpm --filter @admetos/web build
FILES_TEST_RESTORE=only node e2e/files/run.mjs
```

Run after installing dependencies and building shared packages. The full [Files suite](../testing/files.md) includes these tests. The health test uses recorded response shapes and a real local SQLite schema. It checks 965 versions, 17 archived references and 818 distinct originals, including a changed multipart body, a damaged held file and a disappearing object. The signed-in test also verifies the actual local D1 and R2 contents. The settlement test runs the Accounts, Billing and Events handlers with a test wallet. No production credits are used.

The rehearsal stops the local Workers, checksums their private D1 and R2 state, changes only the original synthetic account, rejects a damaged snapshot and starts a separate restored copy. It checks both revisions, a revoked share, a second session, pending parts and reservations, then tests last-copy removal. It proves the local recovery path. It cannot establish the availability or retention of a hosted backup.
