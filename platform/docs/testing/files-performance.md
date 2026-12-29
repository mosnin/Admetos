# Files performance and request counts

## Reproduce the run

From `platform` run `FILES_TEST_LOAD=1 pnpm --filter @admetos/e2e files`.
Use a test machine with Chromium, the workspace dependencies and no other
process using the loopback fixture. The local test creates 32 synthetic
members. It never uses a real account or bucket. For the high-cardinality
test and transfer limits see [Planning a Files library](files-scale.md).

Numbers below come from a December 29, 2026 run against local workerd,
D1 and R2 emulation on one development machine. The browser sent the
normal Web requests and Web called the Files and Collab Workers. The
fixture creates synthetic signed sessions. The preview run used the
optional local document processor and existing generated test content,
including over 2,000 folders and 173 previous discussions. The one-command
test above starts with empty storage and omits optional processors.
Results vary with the machine, existing content, browser cache, processor
configuration and background refreshes. This is a reproducible functional
check. Production latency, sustained capacity and invoices require live
measurement.

## Simultaneous activity

Each member lists a shared folder, searches for a shared file and reads
a different 512-byte range three times, interleaved with one private
multipart upload. The check compares every range, reopens every private
file, attempts a cross-user read and reconciles reservations and storage.
After the owner revokes all 32 grants, each member must lose both search
visibility and access by the original URL. All checks passed. Each upload
had unique contents. The 32 completions accounted for exactly 524,784
additional bytes and left no additional reservations.

| Completed operation | Samples | Median, ms | 95th percentile, ms |
| --- | ---: | ---: | ---: |
| List folder | 96 | 297 | 420 |
| Search | 96 | 384 | 489 |
| Read a range | 96 | 204 | 377 |
| Private upload including reservation and completion | 32 | 795 | 1,081 |
| Reopen private file | 32 | 135 | 290 |
| Deny a different member | 32 | 194 | 202 |
| Check content and search after revocation | 32 | 503 | 504 |

The mixed window counted 32 R2 Class A calls and 136 Class B calls.
It includes work through the private-read checks. Grant creation and
revocation are outside that window. The reported D1 totals were 3,488
statements, at least 821,679 rows read and 1,664 written. In this sample,
800 statements did not expose row statistics. Search across a workspace
is more expensive than opening a bounded folder. Measure with the expected
queries and mix of shared and private content before choosing a paid plan.

## Opening previews

A fresh Chromium context used 120 ms of emulated latency, 1.5 Mbit/s
downstream and 750 kbit/s upstream. The cold folder showed its first file
in 4,282 ms. It made three thumbnail reads. The table measures a click
until the first expected text, first rendered PDF canvas, ZIP folder,
decoded image or video metadata. The second pass reopens each file in
the same tab. Each cell is a single observation. These tiny generated
fixtures exercise format handling and client startup. Video startup here
does not measure continuous playback or long seeking.

| File | Source bytes | First open, ms | Reopen, ms | R2 Class B calls, first / repeat | Standard R2 operation cost per million opens, first / repeat |
| --- | ---: | ---: | ---: | ---: | ---: |
| Markdown | 129 | 1,564 | 914 | 1 / 1 | $0.36 / $0.36 |
| Two-page PDF | 859 | 3,572 | 549 | 1 / 1 | $0.36 / $0.36 |
| XLSX | 1,105 | 1,593 | 273 | 1 / 1 | $0.36 / $0.36 |
| DOCX | 259 | 1,582 | 1,940 | 2 / 2 | $0.72 / $0.72 |
| ZIP | 287 | 1,058 | 331 | 1 / 1 | $0.36 / $0.36 |
| PNG | 14,510 | 494 | 364 | 1 / 1 | $0.36 / $0.36 |
| WebM | 17,514 | 757 | 164 | 2 / 0 | $0.72 / $0.00 |

The DOCX fixture is a minimal ZIP with text and lacks a full document's
layout. The private renderer tried it before the text viewer opened it.
The 15-second shell refresh overlapped both DOCX measurements. Video can
reuse browser media buffers. No Class A calls occurred in these preview
windows. Converting a real video or office document can create additional
objects and incur compute and storage costs. Range requests, actual data
read, derivatives, errors and cache behavior vary by file.

**Pricing basis.** Each row multiplies the measured operation count by
the published [R2 Standard rate](https://developers.cloudflare.com/r2/pricing/)
of $0.36 per million Class B requests. Class A costs $4.50 per million.
Treat these as marginal R2 request estimates before included allowances
and rounding. They exclude storage, [Workers](https://developers.cloudflare.com/workers/platform/pricing/),
[D1](https://developers.cloudflare.com/d1/platform/pricing/), Durable
Objects, conversion, speech, scanning, OCR, analytics and billing overhead.
They do not set an Admetos customer price.

## Why the request counts changed

- The two shortcut panels now have distinct keys. In one refresh the app
  shortcut read dropped from 48 calls to one. The test checks this bound.
- A signed-in person listing discussions now gets up to 200 room
  summaries per service call with a two-statement D1 batch. No version
  list is fetched for each room. Opening and commenting have independent
  permission checks. An unsuccessful batch hides those file rooms.
- A folder and its limited-access entries use separate index lookups.
  For the same seven-file view, a separate unthrottled trace dropped from
  407 to 66 Files statements and from 5,825 to 1,589 reported rows read.
  Both figures exclude rows omitted by D1's `first` and `raw` APIs.

## Instrumentation boundaries

`local-usage.ts` wraps the private Files service bindings only in the
loopback fixture. The measurement starts before the action and ends 650 ms
after the readiness signal. It includes coincident Files maintenance and
polling in that isolate and can miss later work. `background` flags a
shell session refresh. `api` includes other Web calls. `bytes` reflects
R2 object or range lengths and `transferred` is Chromium's network
counter. Neither measures actual billable bytes. Counters omit other
Workers' database operations and the SQL inside a processor. No object
keys, credentials or content are captured. Never point the fixture at
a deployed account.

## Emptying a large Trash

Run the database test from `platform` with
`FILES_TEST_TRASH_SCALE=1 pnpm --filter @admetos/drive exec vitest run test/delete-queue.test.ts --reporter=verbose --silent=false`.
It generates 100,000 synthetic one-byte records and versions in SQLite.
Three quarters are independent Trash entries, and the rest belong to a
trashed folder. The queue uses the same accounting, deletion, audit,
outbox and search logic as the Worker. The test replaces R2 with the
in-memory store. It verifies a zero final balance, a drained cleanup
queue and exactly 100,000 file events and audit records.

One run on December 29, 2026 with migrations through 0069 measured 452 ms
for review and 669 ms for confirmation, including the first cleanup group.
Draining the queue in a tight loop took 24.36 seconds. The initial request
and subsequent groups made 783 calls to the object store adapter. The
median subsequent group took 22 ms and the 95th percentile took 62 ms.
The test excludes network round trips, object transfer, asynchronous
scheduling, and event delivery. In the deployed service, scheduled work,
the Worker's background lifetime and a visible progress panel advance the
queue in bounded groups. The local result cannot predict completion time
for a deployed account.

Use `FILES_TEST_SELECTION=large` with the browser suite to exercise a
second path through local workerd, D1 and R2. It creates 104 top-level
Trash entries and 15 files in a synthetic private space, cancels a review,
restores and re-trashes one item, and confirms a fresh review. The test
checks progress after reload, exact usage, and survival of a new entry
added after the review was displayed.
