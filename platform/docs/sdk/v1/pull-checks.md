# Verify pull delivery

[Run a worker](consumers.md) · [Test protocol](experiments.md) · [Verification](verification.md) · [Version history](versions.md)

**One lease from a page of 500 large envelopes** transferred 65,818 bytes of stored event bodies to the new handler. The earlier handler read 32,909,892. Both returned the same event. The new service also updates an index for each event and records a changing position token when making a claim.

These are local results from a fixed queue and a separate HTTP test. A claim, a local product commit and a successful acknowledgement are three different facts.

## Compare database work

The [Node 22 report](evidence/pull-node22.json) and [Node 24 report](evidence/pull-node24.json) include the original service and six variations. The tests use the same inputs and reverse the order of the variations on the second runtime. Each starts with 121,020 synthetic log rows across thirteen workspaces, one empty. Each workload resets the position, pending leases, receipts and failures. The total is 30 scenarios × 7 variants × 2 runtimes, or 420 checks of each storage implementation.

| Queue and requested work | Earlier D1 reads | Current D1 reads | Earlier writes | Current writes |
|---|---:|---:|---:|---:|
| Empty | 7 | 8 | 0 | 0 |
| Exact type absent | 120,044 | 8 | 0 | 0 |
| 10 matches after 30,000 unrelated events | 120,046 | 142 | 50 | 61 |
| Same matches with a product prefix | 120,046 | 154 | 50 | 61 |
| Same matches across products | 120,046 | 158 | 50 | 61 |
| Five remaining after a cursor | 26 | 77 | 25 | 31 |
| One selected large envelope | 1,009 | 1,022 | 5 | 7 |
| 100 large envelopes | 1,207 | 2,111 | 500 | 601 |
| 500 delayed large envelopes | 2,507 | 3,006 | 0 | 0 |
| 1,000 outstanding in a busy queue | 13,006 | 14,006 | 0 | 0 |
| 12,000 replays waiting | 62,015 | 26,121 | 40 | 51 |

The D1 columns are local workerd metadata for loading one consumer, selecting work, taking leases, noting delivery receipts, reloading that position and reading lag. The test bypasses HTTP, installation lookup, the limiter, local application work and subsequent acknowledgement. It measures work at the storage boundary. It does not measure production billing or response time.

| Work | Earlier | Current |
|---|---:|---:|
| Envelope bytes, 10 selected out of 500 large items | 32,909,892 | 658,181 |
| Envelope bytes, blocked on 500 delayed large items | 32,909,892 | 0 |
| SQL statements, 100 large items | 210 | 13 |
| Database calls including batches, 100 large items | 8 | 5 |
| SQL statements, one large item | 12 | 13 |
| SQLite allocated bytes after seeding | 104,882,176 | 112,914,432 |
| Local D1 row writes when seeding | 483,592 | 604,612 |

Large event data is exactly 65,536 UTF-8 bytes, including JSON syntax. The fixture uses only ASCII. Body bytes count the serialized event envelopes read by the handler. Metadata, HTTP framing, object allocation and response serialization are additional. Large batches can still be expensive. For 100 large deliveries the new service reads 6,581,892 body bytes.

### Index decisions

- **`pull_topic`** orders by workspace, type and sequence. An exact filter seeks to the cursor. A prefix or cross-app wildcard walks at most 128 distinct types using successor seeks plus an end check. If the set is complete and at most five types match, the service merges their ordered ranges. The same statement determines the latest sequence covered by that set. This prevents a new type arriving between reads from being skipped by a later known type. Unbounded or wider selections use the ordinary log. Local D1 refused six compound branches. The tests exercise five, six, 128 and 129 types.
- **`pull_active`** covers unsettled rows with a positive lease time. The 12,000-replay fixture fell from 50,110 reads with only the topic index to 26,121 with both. The waiting replays themselves have zero lease time. The counter for replays below the floor still depends on their number. A large replay remains an operational concern.
- **Rollout control.** The unguarded successor walk without indexes read 5,088,619 rows in the broad trial. Checking the SQLite catalog explicitly reduced it to 26,253. Requiring the topic index on both successor seeks and falling back only on its absence reduced it to 26,141. With both indexes, a product prefix costs 268 reads with the catalog check and 154 with the required seeks. Other storage errors propagate. An unfamiliar missing-index error can stop the request. Migrate fully.
- **Cost.** The allocated size above comes from SQLite page counts less freelist pages. The increase is 8,032,256 bytes after seeding. The driver also recorded 121,020 extra writes, one per event. After seeding 1,000 delayed rows, the database with the active index used 57,344 more bytes than with only the topic index. Neither size predicts the footprint of a different type distribution or a hosted database.

The active queue window and the 10,000-event lag limit do not bound all work. Counting a replay set, scanning a high-cardinality sparse filter, retiring settled rows and counting failures can each depend on stored history. A busy subject can block a page. The API still has a per-position order and one shared Events service. Record placement alone cannot raise that service's ceiling.

## Check behavior separately

The measurements use `apps/events/src/consumer-store.ts` through the actual service module. A direct pass over the synthetic log checks the selected sequence, attempt, id, payload length, delayed and active totals, dead letters, lag cap, oldest age and full flag. The local D1 run must produce the same result as the Node SQLite run. The Python review independently reconstructs the same decisions, body sizes and receipt counts using the group sizes, expected suffixes, replay prefixes and subject arithmetic. It reads the retained evidence. It performs no deployment or database action.

The samples include delayed rows, expired final attempts, one hot subject, omitted subjects, a hidden event type, replays below the floor and several wildcard widths. They demonstrate agreement where the old service had the intended answer. Additional tests check cases that required behavior changes.

| Check | Expected observation |
|---|---|
| Two claims at the last available slot | Only the snapshot that still matches can take a lease. |
| Another request extended or delayed the same event | An old claim cannot replace that decision or reopen a subject. |
| Expiry, replay and a caller with an earlier clock | Previously reused capacity cannot become active again through an old extension. |
| Two redelivery requests with identical time | The audit covers only the winning rows. |
| Interrupted acknowledgement after the local commit | An exact duplicate uses the existing marker. A lost reply is never reported as accepted. |
| Idle hole before 499 other settled rows | The lag cap is applied to unresolved work after subtracting settlements. |
| Old name reused for another position | The new endpoint rejects the old instance id. A client never retries on a name-only path. |
| New or changed event grant | A stale form asks for review. A withdrawn local approval prevents the reduction. |

The SDK client runs through actual HTTP handlers on a fresh local D1 and across the upgrade. A fixture supplies identity and installation checks there. Each trial publishes 105 events, races four pulls, replays one dead letter, observes one audit, checks 102 grouped receipts and ends with no pending deliveries. The upgrade trial starts on the historical service and retains a live lease before installing migrations and replacing the Worker.

A separate end-to-end test in `e2e/test/demo.test.ts` registers Field Notes, installs it through Accounts, runs an agent's action through MCP and pulls the result with an installed app token. It drops the acknowledgement before and after acceptance, advances the service clock, withdraws the local approval and removes the installation. The bus uses a SQLite D1 adapter there. No remote operator, user or hosted database participates.

## Local timings and limits

These are medians in milliseconds over seven measured **Node SQLite** calls after one warm-up per queue. Times exclude setup and the assertion checks. Node 22 ran the original first. Node 24 ran the variants in reverse. Other computations ran on the same machine, including periods of direct CPU contention. The reports contain the raw samples. Use counts to explain work and run fresh timing trials on an isolated target before projecting performance.

| Workload | Node 22 earlier | Node 22 current | Node 24 earlier | Node 24 current |
|---|---:|---:|---:|---:|
| Empty | 0.569 | 1.004 | 0.494 | 0.834 |
| Exact type, sparse | 26.263 | 2.694 | 12.360 | 1.827 |
| Later page | 1.037 | 1.800 | 1.051 | 1.371 |
| One large item | 150.318 | 12.853 | 21.293 | 3.248 |
| 100 large items | 87.443 | 152.281 | 39.821 | 29.775 |
| 500 delayed large items | 106.867 | 5.375 | 82.272 | 3.350 |
| 1,000 outstanding | 3.055 | 9.923 | 4.248 | 15.869 |
| 12,000 replays | 57.762 | 16.264 | 37.471 | 8.521 |

The timing direction changes across runs for the large batch. An empty queue and a full queue took longer on both. Selecting leases before fetching payloads saves memory traffic here while doing more index and ordering work. This is insufficient evidence for a throughput, latency or concurrent-worker target.

## Reproduce

From the extracted developer kit, with Python 3.10 or newer, check the stored results without any third-party dependency.

```sh
python3 -IBS checks/sdk-pull-evidence.py
python3 -IBS checks/sdk-pull-evidence.py --timings
```

From a built, trusted checkout, start in `platform/` with `KIT` pointing to an installed kit. The local Worker check requires the pinned Wrangler dependencies. The full historical comparison also expects the original source. The script verifies all three control files before executing them. Use a fresh output directory.

```sh
node scripts/sdk-pull-worker.mjs "$KIT/field-notes"
tmp="$(mktemp -d)"
for old in app consumers receipts; do
  git show "cf90ec7:platform/apps/events/src/$old.ts" > "$tmp/$old.ts"
done
python3 -IBS scripts/sdk-pull-suite.py "$KIT/field-notes" \
  --controls "$tmp" --output "$tmp/trial.json" \
  --compare docs/sdk/v1/evidence/pull-node22.json
```

Use `--reverse` and the second report on Node 24. Omitting `--controls` runs the new service and experimental guard variants without the old release. `--compare` checks the selected delivery order, attempts, payload lengths, receipt counts, dead letters, lag and service observations. Database versions, plans, costs and timings can vary. The retained service sources correspond to `0a27e09` and the installed SDK and starter to `320ee7b`. Both trials used SQLite 3.54.1, Wrangler 4.171.0, Miniflare 5.20261201.0-beta and workerd 1.20261201.1. The comparator exercises synthetic local services only.
