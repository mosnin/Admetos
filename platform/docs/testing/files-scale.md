# Planning a Files library

## Size and action limits

| Scope | Current behavior |
| --- | --- |
| Library | This test uses 100,000 files plus five folders. Files enforces a byte cap. This sample does not establish a maximum item count or a service guarantee. |
| Folder | This test opens a folder with 60,000 direct children. Directory and search pages contain up to 100 items, with a continuation cursor and an authorized total in the web client. Folder depth is limited to 32. |
| Storage | The default ceilings are 10 GiB personal and 100 GiB team. Managers may lower the ceiling, set team and app budgets and choose an alert threshold. Versions and trash consume capacity. Each account has 1 GiB included. |
| Upload | A single upload can use up to 5 GiB in 8 MiB parts within 24 hours. A configured scanner can impose a lower ceiling. The supplied ClamAV service limits each file to 512 MiB. The web uploader accepts up to 2,000 files and empty folders per batch. |
| Recovery | Review 40 changed files per time page or select up to 100 explicit files for a plan. Trash and bulk undo last 30 days. Pinned or protected versions can outlive the rolling history. |
| Select across pages | Review up to 100,000 results and exclude up to 5,000. The usual actions support up to 2,000 selected items and also have their own limits. For larger sets use Star, Unstar, Move to trash or Restore. |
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

In this local Linux run, the seeded SQLite database occupied 150.1 MiB. Common name matches require ranking and counting many more results than opening a folder. The search measurement covers the first 100 matches and the authorized total. The selection measurement captures all 80,000 matches in 800 pages. The test rechecks the last page, then confirms one exclusion and verifies the remaining 99 references there.

| Operation | Median ms | 95th percentile ms | Max statements |
| --- | ---: | ---: | ---: |
| Open workspace folder | 81.26 | 140.70 | 7 |
| Continue sorted page | 84.13 | 109.87 | 7 |
| Open team folder | 44.74 | 56.66 | 8 |
| Open inherited folder | 26.99 | 39.98 | 12 |
| Ranked content search | 282.20 | 304.46 | 11 |
| Search frequent name | 354.87 | 563.21 | 10 |
| Plan all search matches | 586.24 | 783.13 | 5 |
| Verify final planned page | 4.81 | 54.66 | 8 |
| Shared with me | 7.12 | 8.42 | 8 |
| Sort storage | 117.32 | 141.10 | 8 |
| Grant, check, revoke, recheck | 2.04 | 2.94 | 16 |
| Restore an older version | 4.70 | 6.41 | 32 |
| Trash and purge with history | 3.76 | 5.75 | 24 |

A page of inherited files previously prepared 211 statements. This run prepares 12. Each page resolves its own membership, current grants, archived teams and departed accounts in a bounded batch. Opening content still performs a separate access check.

Before sizing a live deployment, repeat these scenarios with several accounts, realistic document lengths and keyword distributions, simultaneous uploads, expiring shares and peak read traffic. Record D1 rows read and written, database size, CPU and wall time, scanner backlog, R2 operations, full browser latency and p95 error rates. Plan capacity for indexing and retained revisions separately.


## Selecting across pages

In a paginated list choose **Select all** or press Ctrl+A or Command+A.
Choose the loaded rows, or use **Review all matches** to inspect the exact
list and uncheck individual rows. The count describes roots. Sharing or
trashing folders also affects their contents. Excluding a child requires
excluding any selected ancestor.

Files snapshots the filtered, sorted references inside D1 for 30 minutes
and retains at most four sets per person and workspace. Only the creating
session can use one. The snapshot contains IDs, version and location checks,
timestamps and count totals. No filenames or query text are retained.
The service reads current access and revision metadata again when it
returns each page. A changed or missing row stops that page. Actions
continue to have their own authorization and operation-specific checks.
A multi-page action commits group by group. Stopping leaves completed
changes in place. Where offered, Undo rechecks the original operations.

The default browser suite covers the 100-row boundary, two sessions,
cancellation, added rows, an updated revision, mobile layout and exclusions.
Set `FILES_TEST_SELECTION=large` on the integrated test to add 2,016
folders. It should leave an excluded folder unchanged while starring and
unstarring the other 2,015 across 21 pages, with just 100 rows rendered
in the main list.
