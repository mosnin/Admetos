# How a save becomes a file

Use this guide when changing upload, recovery or retention code. See the [service map](files.md), [decision record](../adr/0079-files-service-boundaries.md), [user transfer guide](../specs/files-transfers.md) and [operations runbook](../runbooks/files-recovery.md).

A successful save has one D1 publication transaction. R2 owns bytes and the multipart handle. D1 owns the authorization evidence, quota reservation, version identity, audit trail, publication event and work still owed to external systems.

## Limits and ownership

The [contract](../../packages/contracts/src/drive.ts) defines 8 MiB parts, a maximum of 5 GiB per file, an ordinary 24-hour ticket and a default quota of 10 GiB for a personal workspace or 100 GiB for a team workspace. The included 1 GiB is a billing threshold. An account can have a different configured quota. The [capacity check](../../apps/drive/src/storage/capacity.ts) also accounts for reserved bytes, write holds and scanner limits. The [reference scanner](../../apps/drive/scanner/README.md) defaults to 512 MiB. A smaller scanner limit reduces the upload ceiling.

- `org_usage` owns used and reserved bytes. A reservation belongs to the target workspace, including submissions through an upload-only link. Drafts also consume reservations.
- `upload` identifies one proposed file version. A ticket authenticates the transfer through a token digest. It grants no general read access. `upload_part` holds the part number, length, digest and storage receipt.
- `file` points at the current `file_version`. A version ID and object key can differ after a retry, copy, deduplication or restore. Always resolve the key through the version row.
- One live version per physical object carries `counted=1`. A shared object stays while another version reads it. A preservation archive can retain an original after its last live reference leaves.

## Bound each request

Both the [Web gateway](files-gateway.md#pick-a-body-budget) and the [Files HTTP API](../../apps/drive/src/app.ts) use the [shared byte reader](../../packages/sdk/src/body.ts) before a part can change the upload. It checks the declared length, counts actual bytes and cancels at the first overflowing chunk. JSON limits apply to the UTF-8 bytes on the wire. The 8 MiB part ceiling also applies to uploads via a file request. A missing length cannot bypass it. The editor and OCR routes additionally require a positive declared length.

A `413` at this boundary leaves an existing part receipt alone. Retry the expected part size from the upload ticket. A length mismatch, interrupted stream, invalid UTF-8 or malformed JSON is invalid input. An empty optional body on the signed URL endpoint is still accepted. The [HTTP tests](../../apps/drive/test/request-bodies.test.ts) check the state before and after a retry. The [Web tests](../../apps/web/test/worker-drive.test.ts) verify that a rejected body never reaches the service binding.

## Transfer states

```mermaid
stateDiagram-v2
  [*] --> Starting: allocate multipart handle
  Starting --> Open: adopt handle and reserve
  Starting --> Release: withdraw or recover
  Release --> [*]: acknowledge abort
  [*] --> Open: reserve single part
  Open --> Open: claim and acknowledge a part
  Open --> Aborted: cancel or expire
  Open --> Checking: claim complete manifest
  Checking --> Checking: take over stale claim
  Checking --> Held: inspection unavailable and hold allowed
  Held --> Checking: approved retry or recovery
  Held --> Aborted: discard or expire
  Checking --> Completed: publish in D1
  Checking --> Aborted: reject or invalidate
  Completed --> [*]
  Aborted --> [*]
```

`Starting` and `Release` are sparse records in `files_multipart_cleanup`. The other states represent `upload.status`. Checking and Held both use `completing`. The `scan_wait` field distinguishes the first inspection (`0`), waiting for review (`1`) and checking already sealed bytes (`2`). Completed is a terminal transfer state. Inspect `file.scan` separately before serving content.

### 1. Reserve once

[Begin](../../apps/drive/src/uploads/begin.ts) checks input, current authority and destination. [Reservations](../../apps/drive/src/uploads/reservations.ts) generates ticket, version and object identifiers. A single part goes directly to the reservation batch.

For a multipart transfer, [stage the handle](../../apps/drive/src/storage/multipart.ts) in D1 after R2 allocates it. The reservation batch asserts that the staging row is still available, consumes it, claims any folder slot, applies quota and link limits and creates the open ticket. The whole batch commits or rolls back. Recovery can take the provisional handle after five minutes.

If a response is lost, withdraw only a handle still owned by the staging row. Check the generated ticket, original token digest, key, handle, expiry, state and revision before returning it. The resumable Web path can replay the same start intent for the same actor and input only while the original ticket is still untouched. A new request without that intent has no general replay guarantee.

### 2. Write parts

[Claim the part](../../apps/drive/src/uploads/parts.ts) in D1, then write to R2. A writing part is absent from the received manifest until its claim is acknowledged. A replacement immediately invalidates the previous acknowledgement. Each claim and acknowledgement advances `parts_revision`. The first part also supplies the leading bytes for type inspection.

A new single-part attempt gets a fresh object key. An old PUT can complete after a newer save. It can only write its retired key. The claim transaction queues the old key and a late writer requests cleanup again. Multipart completion supplies R2 the ordered ETags. A displaced part cannot be silently substituted.

A lost PUT response can leave the Worker unable to confirm whether R2 wrote the object. When cancellation or a replacement retires such a key, the service tries an eager delete and keeps the D1 cleanup row for a second pass one ticket lifetime later (24 hours). The initial delete takes no receipt. Even if its response arrives after the scheduler claims the second pass, it cannot clear that job. A writer that observes its own successful late PUT can request an immediate new generation.

This bounds the automatic recheck window. A provider write delayed beyond the second deletion with no surviving caller needs [inventory reconciliation](../runbooks/files-recovery.md#reconcile-the-private-bucket). The key is never reused. A pending physical check holds no user quota.

### 3. Claim completion and inspect

[Completion](../../apps/drive/src/uploads/complete.ts) validates all [part receipts](../../apps/drive/src/uploads/claims.ts) in number order, including lengths, ETags and SHA-256 values. Zero bytes still require one acknowledged part and a real object. The transition to `completing` compares the token digest, revision, status and expiry. Every outcome compares the current claim again inside its D1 write.

| Evidence | What it establishes |
| --- | --- |
| Upload ID, `completing_at`, `parts_revision`, `token_hash` and `scan_wait` | Which request may commit this outcome. A takeover after five minutes invalidates the older claim. |
| Ordered ETags, object key and [stored length](../../apps/drive/src/uploads/seal.ts) | The selected bytes exist at the expected length. R2 can accept completion and lose its reply. A missing upload handle alone proves neither success nor failure. |
| [Inspection](../../apps/drive/src/uploads/inspection.ts) | Sniffed type, digest and scan verdict for those bytes. A single part uses the body digest. Multipart uses SHA-256 over the ordered binary part digests. Compare like algorithms when verifying a download. |
| [Eligibility](../../apps/drive/src/uploads/eligibility.ts) and [proof statements](../../apps/drive/src/uploads/proofs.ts) | Current actor, request or selection rights, destination, version and operation-specific preconditions. Check again after a long scan. |

When a required scanner fails, eligible new resumable Web uploads wait for the uploader to review in Storage. A [manual retry](../../apps/drive/src/uploads/review.ts) verifies the destination, rotates the credential and revision, and checks the manifest again. The scheduler skips an unexpired personal hold. External intake has its own moderation rules. Rejected replacements leave the clean version intact.

### 4. Publish or release

The [publication batch](../../apps/drive/src/uploads/publication.ts) asserts the current claim and destination, applies proofs, writes the version and current file, chooses an eligible existing object within the same space, releases reserved bytes, charges only counted bytes, records the storage peak, completes the upload and records audit and outbox entries. It reads the exact saved row and any existing thumbnail before returning. A second writer can save again while the first writer is indexing.

[Cancellation](../../apps/drive/src/uploads/abort.ts) uses the current state predicate for the quota release, link allowance, part removal, cleanup intent and final state. A losing request cannot roll back a newer owner's work. A held or blocked file must follow the applicable inspection policy. Never repair it by changing the scan field directly.

### 5. Finish derived work

[Search and previews](../../apps/drive/src/storage/previews.ts) use the version and preview stamp to avoid mixing outputs. [Retention](../../apps/drive/src/items/retention.ts) checks up to six excess versions per author class in a pass. The newest 50 link versions and the newest 50 other versions have separate windows. The deleting transaction rechecks the window, current version, pin, preservation hold, undo period and active app grant. One surviving reference takes over accounting when necessary.

Saves beyond the history window, restores and unpins record a review in `files_hold_prune` in the same transaction. A hold release also queues the file. The scheduler rotates four files per sweep. A job retires only when neither author class has an eligible version. A committed deletion can return successfully while R2 or search cleanup remains queued.

## Replay a receipt

A retry is a read of a past decision. The [receipt check](../../apps/drive/src/uploads/eligibility.ts) verifies the ticket lifetime, uploader or scoped grant, original workspace, space, folder and current file access. It checks expiry again after awaiting authority. See the [receipt tests](../../apps/drive/test/completed-receipts.test.ts) and [public request tests](../../apps/drive/test/requests.test.ts).

| Condition | Status lookup | Complete again |
| --- | --- | --- |
| Current version, valid access | Original file and version IDs | Same revision, no second charge or event |
| Later save or restore, authorized member | Original IDs | `409`. Refresh the file before deciding whether to edit again. |
| Different revision for a guest or selected app | `404` | `404` |
| Moved to another folder or space, trashed, expired or access removed | `404` | `404` |
| Temporary authority failure | `503` | Retry after recovery. The save stands. |

A file request or edit link has its own [limited receipt](../../apps/drive/src/sharing/requests.ts). It never reveals the file or version IDs. Both the link and the upload ticket must still be live. The Web status response also omits the file ID.

## What to do after an interruption

| Failure point | Durable evidence | Safe recovery |
| --- | --- | --- |
| R2 allocated a handle before the first D1 write | R2 alone knows the handle | The bucket rule aborts incomplete multipart uploads. Cover all `o/` keys and allow the recovery window. |
| The reservation reply was lost | Provisional handle **or** committed ticket | Use the exact ticket or eligible start intent. A delayed reservation loses once recovery claims the handle. |
| A part writer stopped | Unacknowledged claim | Retry the same part after its lease. Continue only from the acknowledged manifest. |
| An unacknowledged PUT was cancelled or superseded | A new key on retry and a delayed cleanup job for the old key | Observe `deferred_put_checks`. Allow the scheduled second pass even if the first deletion succeeded. |
| Completion timed out or the metadata probe failed | Completing ticket and part receipts | Leave a transient failure for recovery. Verify object length before inspection. Abort confirmed missing or inconsistent bytes. |
| A scanner outlived its claim | New completion timestamp or revision | The stale verdict has no effect. Let the current owner finish. |
| Publication committed before a reply arrived | Completed ticket, version and outbox | Check the original version in [the receipt](#replay-a-receipt). Do not resubmit the file after a subsequent save. |
| Pruning, indexing, R2 deletion or search cleanup failed | History request, index state or `file_cleanup` row | Retry the derived operation. Never resubmit the original save merely to trigger cleanup. |
| An old deletion reply arrives late | A new generation on the same cleanup key | Acknowledge only the observed generation. Retain outstanding work and check [backlog counts](../runbooks/files-recovery.md#investigate-a-cleanup-backlog). |

[Maintenance](../../apps/drive/src/jobs/sweep.ts) claims up to 100 fresh and 16 due deletes **per kind**, and up to 20 fresh and 8 due multipart jobs. The [backoff](../../apps/drive/src/storage/retry.ts) reserves the next attempt before the external call. An invocation can report a failure after independent stages have progressed. Treat the failure as a request to investigate that stage.

## Schema and test references

Two [bounded models](../testing/files.md#check-transfer-interleavings) exercise the ordering between D1, R2 and delayed callers. Follow [the publication model](../../specs/tla/README.md#files-publication) when changing claims and [the reclamation model](../../specs/tla/README.md#files-reclamation) when changing acknowledgement or retry logic.

| Boundary | Migrations | Regression cases |
| --- | --- | --- |
| Claims, destination and capacity | [0011](../../apps/drive/migrations/0011_files_consistency.sql), [0045](../../apps/drive/migrations/0045_upload_holds.sql), [0067](../../apps/drive/migrations/0067_drop_review.sql) | [Consistency](../../apps/drive/test/consistency.test.ts), [claim ownership](../../apps/drive/test/completion-owner.test.ts) |
| Inspection and download integrity | [0018](../../apps/drive/migrations/0018_quarantine.sql), [0072](../../apps/drive/migrations/0072_invalidate_search.sql), [0089](../../apps/drive/migrations/0089_download_parts.sql) | [Stored bytes](../../apps/drive/test/upload-integrity.test.ts), [previews](../../apps/drive/test/previews.test.ts) |
| Resumable starts and abandoned handles | [0079](../../apps/drive/migrations/0079_upload_start.sql), [0091](../../apps/drive/migrations/0091_multipart_cleanup.sql) | [Reservation recovery](../../apps/drive/test/reservation-recovery.test.ts) |
| Stalled transfers and cleanup age | [0092](../../apps/drive/migrations/0092_recovery_age.sql) | [Clock and claim preservation](../../apps/drive/test/maintenance.test.ts), [offline health check](../../e2e/files/health.mjs) |
| History, holds and physical cleanup | [0010](../../apps/drive/migrations/0010_trash.sql), [0059](../../apps/drive/migrations/0059_preservation.sql), [0090](../../apps/drive/migrations/0090_cleanup_retry.sql) | [Retention recovery](../../apps/drive/test/retention-recovery.test.ts), [maintenance](../../apps/drive/test/maintenance.test.ts) |

Run the [focused checks](../testing/files.md#service-boundaries-and-recovery) after changing any of these boundaries. See [migration and release](../runbooks/files.md#migration-and-release) before updating a deployed environment.
