# Planning a Files library

## Size and action limits

| Scope | Current behavior |
| --- | --- |
| Library | This test uses 100,000 files plus five folders. Files enforces a byte cap. This sample does not establish a maximum item count or a service guarantee. |
| Folder | This test opens a folder with 60,000 direct children. Directory and search pages contain up to 100 items, with a continuation cursor and an authorized total in the web client. Folder depth is limited to 32. |
| Storage | The default ceilings are 10 GiB personal and 100 GiB team. Managers may lower the ceiling, set team and app budgets and choose an alert threshold. Versions and trash consume capacity. Each account has 1 GiB included. |
| Upload | A single upload can use up to 5 GiB in 8 MiB parts within 24 hours. A configured scanner can impose a lower ceiling. The supplied ClamAV service limits each file to 512 MiB. The web uploader accepts up to 2,000 files and empty folders per batch. |
| Recovery | Review 40 changed files per time page or select up to 100 explicit files for a plan. Trash and bulk undo last 30 days. Pinned or protected versions can outlive the rolling history. |
| Bulk actions | A bulk plan can cover up to 100 items. Copy plans count descendants. The client can gather additional pages and split work into multiple requests. Each request rechecks permissions. |
| ZIP export | Select up to 250 roots per plan, with up to 4,000 entries, 5 MiB of planning metadata, 80 entries per part and 150 parts. Part sizes are 128, 512, 1,024 or 2,048 MiB. Review the manifest for omissions. |

## Reproducing the measurements

Run from `platform/` with Node 24 and pnpm 10.28.0.

```sh
FILES_TEST_SCALE=1 pnpm --filter @admetos/drive test test/scale.test.ts --reporter=verbose --silent=false
```

The test prints a `FILES_SCALE` JSON row. Ordinary test runs also exercise the assertions on a 2,000-file fixture.

The large run uses the worker’s TypeScript operations, the complete SQLite migration chain, FTS5 and a D1-compatible in-memory adapter. It generates metadata for 60,000 workspace files, 15,000 team files, 5,000 files under an inherited folder grant and 20,000 private files, 500 of which have direct commenter grants. Each has a clean version and a short searchable body. Real writes to an in-memory blob store provide the additional files used for version recovery and purge. Assertions cover access removal, counts against independent queries, page overlap, returned roles, cleanup of storage totals and stale search locators.

The table shows wall time in milliseconds across 20 sequential calls per operation, including the first call. The 95th percentile is the nineteenth sorted result. Statements count SQL preparations, including statements grouped into a batch. A batch can reach the database in one round trip. Timing varies with host load. Network round trips, production R2 bytes, live scanning, D1 quotas, browser paint, sustained traffic and concurrent writers need separate staging measurements.

## Measured sample

In this local Linux run, the seeded SQLite database occupied 149.6 MiB. Common name matches require ranking and counting many more results than opening a folder. The test measures the first 100 matches, including the authorized total.

| Operation | Median ms | 95th percentile ms | Max statements |
| --- | ---: | ---: | ---: |
| Open workspace folder | 63.18 | 80.75 | 7 |
| Continue sorted page | 73.65 | 97.04 | 7 |
| Open team folder | 28.33 | 51.93 | 8 |
| Open inherited folder | 26.47 | 57.43 | 12 |
| Ranked content search | 417.27 | 641.33 | 11 |
| Search frequent name | 525.41 | 994.74 | 10 |
| Shared with me | 22.55 | 42.94 | 8 |
| Sort storage | 336.69 | 488.16 | 8 |
| Grant, check, revoke, recheck | 4.25 | 8.83 | 16 |
| Restore an older version | 8.55 | 29.95 | 32 |
| Trash and purge with history | 9.58 | 27.75 | 24 |

A page of inherited files previously prepared 211 statements. This run prepares 12. Each page resolves its own membership, current grants, archived teams and departed accounts in a bounded batch. Opening content still performs a separate access check.

Before sizing a live deployment, repeat these scenarios with several accounts, realistic document lengths and keyword distributions, simultaneous uploads, expiring shares and peak read traffic. Record D1 rows read and written, database size, CPU and wall time, scanner backlog, R2 operations, full browser latency and p95 error rates. Plan capacity for indexing and retained revisions separately.
