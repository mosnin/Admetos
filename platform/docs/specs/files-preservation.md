# Preservation in managed workspaces

Preservation is an optional, fixed-term hold for explicitly selected Files records. It protects version bytes across ordinary history pruning, permanent deletion, member departure and workspace closure. An organization decides whether this scope meets its obligations. This implementation has no certification, immutable storage guarantee, indefinite retention or legal approval.

## Enabling a workspace

1. Decide who may initiate, review and release holds. Document the authority, retention duration, recovery process and storage costs. Obtain approval for preserving originals after a workspace closes. A closed workspace cannot use the Files interface to retrieve them.
2. Configure `FILES_PRESERVATION_ORGS` for production or `FILES_PREVIEW_PRESERVATION_ORGS` for preview when preparing the [local deployment files](../runbooks/files.md). Use up to 100 unique, comma-separated organization IDs. Test and production lists must be disjoint. Neither stage enables this by default. The Files Worker receives the list in its own `FILES_PRESERVATION_ORGS` variable.
3. Apply migration `0059_preservation.sql` after its predecessors. Verify that the scheduled cleanup worker runs, only approved operators can access R2 and D1 directly, and no bucket lifecycle rule deletes live originals by object age. Include preserved original references in storage reconciliation. Check the audit trail, expiry and restoration on synthetic records in the selected deployment.
4. Access requires a verified human owner or administrator signed in through Admetos. Removing an organization from the configured list blocks new cases and review access. Existing holds remain in force until expiration. Record the active cases before changing this setting.

## Start or extend a hold

Under **Files settings → Preservation**, an owner selects **New hold**, enters a non-sensitive case reference and chooses 30, 90 or 365 days. Search by file name or ID and select up to 100 files per review. A case can contain 1,000 files and an organization can have 100 open cases. **Add files** extends an existing case’s scope. Other files in the same folder and newly created siblings remain outside the case.

Review the exact names, IDs, sizes, versions, expiration and closure effect. Confirm only if authorized. The ten-minute review is tied to this owner, session, workspace, scope and current revisions. If a file changes or permanent deletion wins the race, review again. The transaction either preserves the entire reviewed set or creates no new hold.

Eligible files are clean shared workspace and team records, including recoverable items in Trash. Personal workspaces, members’ private folders, limited folders, app attachments and blocked submissions are excluded. A hold protects existing and future revisions, including data authored by a member who later leaves. It does not freeze editing or ordinary sharing. Use content locks, access controls and data protection rules separately.

Preserved versions still use the workspace’s storage. The sum in the review includes every revision’s logical size. Deduplicated bytes count once for storage. An owner can extend the term to a later date measured from today. Review the expiration date before relying on a hold. The service does not assume that a pending investigation extends it.

## Review, export and audit

- Use **Reviewer access** to grant a different active owner or administrator access for one, eight or 24 hours, up to the case expiry. Choose search, export and case activity independently. Export requires search and an additional confirmation. The case owner can inspect the log. There is no automatic case-search or export permission for the owner. Normal library rights still apply outside the case.
- Search by current name, name at preservation, version or file ID, checksum or media type. Narrow by contributor and UTC dates. **Also search available text** checks at most 512 KiB per version and 12 versions per page, using original or previously extracted text. Follow the pagination even when a page has no matches. The interface identifies partial text coverage. This search does not generate missing OCR or read encrypted contents. Item download restrictions apply to excerpts.
- Select up to 20 versions for a ZIP of up to 2 GiB. For a larger file, export that single original and its manifest separately. Treat the saved bytes as untrusted. Neutral filenames map to the originals in the manifest. The manifest records the case, reviewer, names, author IDs, times, sizes and digests. Single-part digests cover the file bytes. Multipart digests cover the concatenated binary SHA-256 digests of successive 8 MiB parts, as in Files storage.
- Download requests require the same authenticated session and expire after at most five minutes. An updated grant closes earlier requests. Authorization, source eligibility and download controls are checked before serving and at each new archive entry. If a grant ends between entries the stream can fail. Discard incomplete exports. Saved copies cannot be recalled.
- **Case activity** shows creation, added scope, permissions, searches, export preparation, download requests, original reads, release and expiry. It omits searched terms, excerpts and filenames. A read indicates that the service opened the bytes. It cannot prove that a recipient finished saving them. The application’s append-only audit log and the case reference have a separate lifetime from the originals.

## Release, expiry and closure

An owner can request early release. A different authorized manager has 24 hours to confirm. Until confirmation the hold continues. The owner can withdraw a request. Expiration is automatic. Cleanup resumes ordinary version and Trash policies in bounded batches. Another active case on the same file continues to protect it. The service does not promise a grace period after release.

A workspace closure ends case access, removes reviewer grants and follows the normal live-library purge. A transaction records protected originals in `files_hold_archive` before deleting their live versions. This reference keeps the original R2 object even if its other references disappear. Previews, indexes and unheld objects follow normal cleanup. The archive is outside the active storage meter. Operators must account for its cost separately. Only the controlled retention period, approved during setup, justifies these references.

No public, member, app or case-download API can read a closed workspace’s archive. A separately authorized operator process would be needed to retrieve a closed case. At expiration, the scheduled worker removes archived references in batches and queues object cleanup only when the last live or preserved reference is gone. Investigate missed sweeps or R2 errors as retention incidents. Provider backups and independent exports have their own lifecycles.

The scope excludes collaboration messages, audit events as evidence, drafts, caches and data in other products. A workspace’s privileged infrastructure operators remain trusted. Approve the deployment and recovery procedure with the organization before relying on this feature.
