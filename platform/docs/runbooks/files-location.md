# Files data location

The default configuration makes no jurisdiction commitment. **Storage → Where is my data stored?** reports only the configured scope of the Files service. No per-user location selector can move an existing library. The optional EU configuration is for a whole reviewed deployment. Entries shown in Storage describe that configuration, without disclosing account IDs, contract references or infrastructure names.

Run `pnpm --filter @admetos/drive files:inventory` from `platform/` to print the inventory and check local bindings. With `--preview` this targets the separate Files preview. Inventory does not create or change any Cloudflare resource.

## Data inventory and ownership

| Data | Where it can go | Verification for a location commitment |
| --- | --- | --- |
| Originals, all revisions, incomplete transfers, held originals, trash, extracted text, thumbnails, rendition files, OCR results and media posters | Private Files R2 bucket | Match account, bucket creation timestamp, jurisdiction and environment. Inspect lifecycle, access policy, public endpoints, replication, retained keys and recovery procedures. |
| Names, paths, sizes, checksums, access, sharing, sign-in approvals, sync metadata, labels, approval and case records, text search, audit, billing counters and pending events | Files D1 | Check database UUID, jurisdiction, read replicas, retention, restore and service access. |
| Live text sessions and request limits | Files Durable Object namespaces | All room and limiter IDs are derived inside the configured namespace. Provider documentation notes diagnostic and billing IDs can be logged elsewhere. |
| Backups, D1 Time Travel, migrations, incident snapshots, restore tests, exported records and manifests | Cloudflare and operator-controlled destinations | Record region, access, retention, purge and recovery destinations independently. Never restore production backups into an unrestricted preview. |
| Request bodies, downloads, signed links, browser sessions, previews and public pages | Admetos Web, Workers, edge TLS, account/session stores and network | Review traffic routing, regional processing, caches and regional service coverage on each hostname. Keep private responses out of shared caches. |
| Content inspection, OCR, object recognition, text extraction, conversion, audio transcription, thumbnails, model requests and embeddings | Workers, opt-in services, Images, Vectorize, AI and private containers | Review placement, temporary disks, egress, provider terms, retention and logs separately for every enabled binding. Keep required scanning in scope before accepting uploads. |
| Membership, linked references, discussions, tasks, events, push notifications, installations, agent reads, billing, logs, analytics, backups and support tickets | Accounts, Collab, Work, Inbox, event bus, connected products, providers and staff tools | Trace downstream systems, delivery queues, telemetry, redaction, access jurisdictions, subprocessors and exceptional disclosures. |
| Browser buffers, local drafts, offline copies, synced directories, downloads, archives, copies between workspaces and files shared with recipients | Devices, recipients and destination services | Apply device, sharing, delivery and transfer rules. A downloaded copy can leave the service boundary. A hold protects its covered originals only. |

## Optional EU storage scope

1. Confirm with the account owner and relevant provider agreements that the required storage and recovery commitments are supported. Document exceptions and separate processing controls. Approve the exact environment, R2 bucket and D1 database in the change record. This option restricts Files core storage only. It cannot certify an entire organization's residency requirements.
2. For a new environment, request the **eu** jurisdiction at creation for the [R2 bucket](https://developers.cloudflare.com/r2/reference/data-location/) and [D1 database](https://developers.cloudflare.com/d1/configuration/data-location/). Verify the private bucket and the database UUID. Neither service can convert an existing resource by editing its configuration. Automatic placement, proximity and a Western Europe location hint are insufficient.
3. Keep the approval record in a protected file outside source control. The following illustrates its shape with fictional references. Use the actual R2 creation time reported by a jurisdiction-scoped bucket lookup. Choose the last UTC day of the review's validity.

```json
{
  "stage": "production",
  "accountId": "00000000000000000000000000000000",
  "bucket": "admetos-drive",
  "bucketCreated": "2026-12-10T09:15:30.000Z",
  "databaseId": "00000000-0000-4000-8000-000000000000",
  "jurisdiction": "eu",
  "coverage": "files-core-storage",
  "reviewed": true,
  "validThrough": "2027-12-10",
  "contractRef": "example-record"
}
```

4. With the [normal prerequisites](files.md) set, supply `FILES_STORAGE_JURISDICTION=eu` and `FILES_LOCATION_REVIEW` pointing to the file. For preview, use `FILES_PREVIEW_STORAGE_JURISDICTION`, `FILES_PREVIEW_LOCATION_REVIEW`, stage `preview`, the preview database and bucket `admetos-drive-preview`. Use the correct `CLOUDFLARE_ACCOUNT_ID`. Validate with read-only discovery first.

```sh
pnpm --filter @admetos/drive files:inventory --discover --require-ready
pnpm --filter @admetos/drive files:config --discover --write
```

The configuration tool checks the operator's supplied review fields and expiry. Only the operator can verify the contract itself. It compares the exact D1 ID and Cloudflare's jurisdiction, then checks the R2 bucket through the jurisdiction-scoped API and confirms its creation timestamp. If either check fails, it refuses to generate the restricted configuration. It does not provision, migrate or deploy resources. The generated Wrangler file specifies both jurisdictions and applies the same scope to the Files live editing and rate limit namespaces. The review record is excluded from the generated file. Treat the local configuration as a release artifact and rerun discovery for each deployment.

5. Validate a preview deployment with synthetic files. Check upload, inspection, search, live edit, session approval, cross-region transfer restrictions, purge and restore. Confirm the Storage notice, R2 jurisdiction, database identity and object namespace routing in the actual account. Recheck after any binding or contract change.

Review expiry changes the status shown in Files. It does not move objects or change how live room IDs are derived. Renew the review and repeat discovery. Preserve existing placement on rollback. Changing a [Durable Object jurisdiction](https://developers.cloudflare.com/durable-objects/reference/data-location/) creates a different identifier space. Existing deployments require a separate migration, including a write freeze, drained collaboration, backup verification, reconciliation of metadata and every referenced object, retention checks, reindexing, staged cutover and rollback. Plan [edge processing](https://developers.cloudflare.com/data-localization/regional-services/) separately.
