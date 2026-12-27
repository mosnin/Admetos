# Verify workspace Graph reads

[Architecture](README.md) · [Shared records](shared.md) · [Experiment plan](experiments.md) · [Evidence](verification.md)

**27 December 2026 · architecture 1.2.** These are local experiments on synthetic records. The question is how much work the shared Graph can add to one otherwise bounded agent call. Record placement alone gives no estimate for this hop.

[Node 22 report](evidence/graph-node22.json) · [Node 24 report](evidence/graph-node24.json) · [Publication orders](evidence/record-views.json)

## Read the evidence

The reports use Node 22.24.0 and 24.22.3, SQLite 3.54.1 and local workerd with D1. Each trial runs the actual source, including SQL, over fixture data. The Graph trial prepares a fresh statement for each SQLite call, takes one reference read and checks five measured repeats for identical answers. It also compares the answer and SQL shape with a local D1 call. Each variant uses the same 33,454 object and 35,140 link fixture. The inputs include long histories, dense identities, repeated roots and large visible neighbourhoods.

- **Statements** count calls to the database from the measured reader. They exclude service authentication, permission exchange, transport, logging and the other Graph request that constructs a brief.
- **Visits** are summed `meta.rows_read` values reported by local D1. The sum can include index and virtual table work. It differs from records returned and rows sent to the caller.
- **Times** are median wall times in milliseconds in the Node SQLite path or, where indicated, just the JavaScript assembly step. The machine also ran population checks. Use them as local observations. Production latency, concurrency, storage limits, cost, request quotas, CPU allowances and regional failover require a separate study.

## First verify what the reader can see

Test every undirected equivalence graph over four names and all sixteen visibility masks. For each of these 1,024 arrangements, independent matrices compute the visible connected components first and the distances between components second. The real reader agrees on 4,096 root reads, 12,288 walks at depths one through three, 1,024 searches and 1,024 identity groupings for the ranking ledger. Half the roots are absent for this reader.

Of 24 larger comparisons, 22 result digests match the earlier implementation. The two changes are intentional.

1. **Restricted bridge.** The earlier walk used a hidden intermediary to “connect” two visible names. Now only the requested name is in that component.
2. **Crowded identity.** Ninety-nine hidden neighbours used to fill the cut before a visible name. The visible name now joins the requested name. The reader gets both and no spurious cut.

A row outside the audience cannot establish reachability. A name without an indexed record can still be a bare reference. A tombstone retains its audience. A name visible to one principal can be hidden from another. These checks assume a fixed Graph during each measured read. Concurrent edits can change the result.

## What batching changed

The earlier reader fetched each component separately. The new reader shares a map of current cards and visible adjacency within one read batch. Each seed has its own breadth-first traversal and allowance of 32 names. Overlapping partial components do not get two owners in one neighbourhood. A bounded recursive prefetch is used when a deep wave is narrow enough. Prefetched names still require a visible path.

| Fixture | SQL before → after | D1 visits before → after | Node 22 ms before → after | Node 24 ms before → after |
|---|---:|---:|---:|---:|
| Isolated root | 4 → 2 | 8 → 7 | 0.69 → 1.52 | 0.75 → 1.81 |
| Root and 59 neighbours | 182 → 4 | 1,310 → 1,010 | 10.97 → 5.12 | 15.90 → 3.84 |
| Root and 199 neighbours | 602 → 4 | 4,390 → 3,390 | 63.56 → 12.29 | 34.26 → 8.78 |
| Root with 5,000 links, cut at 200 | 602 → 4 | 15,501 → 4,899 | 50.58 → 15.04 | 35.68 → 6.84 |
| 199 neighbours with 32 names each, fans | 801 → 29 | 1,371,122 → 90,353 | 352.96 → 138.87 | 402.11 → 137.92 |
| 199 neighbours with 32 names each, chains | 6,771 → 35 | 100,308 → 90,154 | 563.81 → 132.29 | 497.99 → 159.27 |
| 33 mutually connected names, cut at 32 | 5 → 4 | 1,347 → 5,346 | 0.89 → 3.76 | 1.14 → 3.51 |
| Search with 50 separate results | 151 → 2 | 601 → 401 | 13.80 → 1.32 | 8.05 → 1.62 |
| Search with repeated groups | 156 → 8 | 2,750 → 1,673 | 15.58 → 9.12 | 19.58 → 18.52 |

The most expensive wide cases return 6,369 names. An early recursive version repeated work for each search root. The final combination shares reads for overlapping searches. It still reads extra adjacency in dense components. Even a single isolated root cost more local CPU time in these two samples. The default search can scan more data when text matching is sparse. The maximum observed number of parameters in a statement in the new sample is seven. Pages of 256 names, 33 visible neighbours in each alias direction and 500 ordinary link rows per step bound different quantities. None is a bound on all SQL work. A deep, mixed graph can exceed any target measured only on these shapes.

### Does migration order matter?

With the reverse `same_as` index from Events migration 0015 withheld, all new results and statement counts still match. The 5,000-link case takes 9,900 visits instead of 4,899. In this fixture the additional SQLite index uses 1,646,592 bytes. The figure comes from `dbstat` on the seeded local database. Index creation time and write amplification in a busy production workspace remain open. Migration 0014 for complete views is required by these writers.

### A tiny answer in a busy workspace

One subject with one old event sits among 10,000 unrelated later arrivals. The earlier query could scan the workspace's entire arrival index. The replacement seeks by `(org, subject, subject_seq)`. It retains up to eleven eligible events per name, then merges by global arrival sequence. The eleventh is a cut witness. A later local sequence for one subject must also be a later arrival. Preserve that property on restore and backfill.

| Case | Visits before | Visits after |
|---|---:|---:|
| Single old event plus unrelated cards and claims | 20,013 | 9 |
| One link in the same workspace | 20,036 | 24 |
| Busy single subject | 18 | 15 |
| Two aliases, interleaved events, restricted type and later unrelated history | 9,937 | 115 |

An open claim can match more than one alias. Each result is counted once. Many matching links or excluded rows can still increase the work. A cut in the identity, recent activity, claims or walk propagates to the final brief.

## Relationship continuations

Both directions already have a stable key pair. A disjunction on those keys let SQLite scan preceding links. A row-value comparison starts at the cursor in index order. The real HTTP handler ran against Node SQLite and local D1. Twelve ordinary page bodies, including cursors and hints, agree exactly with the earlier ones.

| Page of ten | Earlier visits | Current visits |
|---|---:|---:|
| First, either direction | 14 | 14 |
| After link 10,999, either direction | 11,013 | 14 |
| After link 8,998, crossing 1,000 restricted entries | 12,012 | 3,014 |
| Final incoming continuation, no remaining entries | 12,015 | 4 |

An extra relationship at the same endpoint tests an equal first key. The fixture includes a tombstone and a reference without a card. The authorization filter remains before the page limit. A hidden run still costs reads. A cursor resumes one list under current permissions. It cannot prove a complete point-in-time export.

## How much data reaches the gateway?

The default endpoints remain available. `view=related` omits an event id and redundant hints when the other record has a live card. Two full 100-entry directions with large cards and long hints went from 1,058,835 to 907,935 UTF-8 bytes. Both cursors and every field consumed by the gateway matched.

For a brief, `view=brief` returns the same root names, neighbour IDs, depths, selected cards, edges and cut. The gateway gets the root card and history in its separate node request. Six of sixteen full neighbourhoods exceeded the gateway's 1,048,576-byte ceiling. Every projected neighbourhood fit. The complete brief after assembly was byte-identical in every comparison, including cases where the older wire response would have been refused.

| 60 visible nodes | Names per node | Full bytes | Projected bytes | Neighbours left in brief |
|---|---:|---:|---:|---:|
| Short names and titles | 1 | 21,589 | 10,307 | 59 |
| Short names and titles | 32 | 332,209 | 11,206 | 59 |
| Long names, short titles | 32 | 1,258,173 | 52,562 | 8 |
| Long names, 200-letter titles | 32 | 1,646,253 | 64,126 | 6 |
| Long names, multibyte title and excerpt | 32 | 5,433,993 | 176,993 | 4 |
| Long names, escaped title and excerpt | 32 | 9,591,993 | 300,893 | 0 |

The last case used 40-character app and kind names, 128-character local IDs, 200 control characters as the title and 500 as the excerpt. The separate root response used 159,636 bytes. A constructed size check replacing the actual star's links with 1,000 long directed edges gave 754,691 bytes. That is a stress fixture, separate from traversal, and does not prove a universal maximum. A model host requiring a complete brief refuses a cut even when the data fits on the wire.

Earlier assembly serialized the entire shrinking document after each removal. Counting exact encoded item lengths and tracking incident links brought median assembly for the largest case from 26.25 to 1.41 ms on Node 22 and 16.09 to 1.19 ms on Node 24. Each implementation ran nine times with alternating order after a correctness check. A separate test re-encodes every step at every integer budget for three smaller graphs. The byte reader checks declared length, counts streamed bytes, refuses invalid UTF-8, cancels on overflow or abort and never releases a partial answer.

An older gateway requests the original view. An older Events reader ignores the optional projection selector. A new gateway can consume either shape within its byte cap. During an upgrade a large request can still fail. HTTP byte limits do not change the assembly limit or a model host's smaller allowance.

## Reproduce locally

From the kit root, verify the retained results without any network or workspace credentials.

```sh
python3 -IBS checks/sdk-graph-evidence.py
```

For the actual queries use the installed repository, Node 22.24 or 24 and Python 3. Run from `platform/`. The suite starts local workerd instances, uses synthetic rows and requires an unused output file.

```sh
pnpm build:packages
python3 -IBS scripts/sdk-view-sql.py --check
python3 -IBS scripts/sdk-graph-suite.py \
  --compare docs/sdk/v1/evidence/graph-node22.json \
  --output /tmp/admetos-graph.json
```

To include earlier implementations, use a trusted checkout with the primary development history. The suite verifies the three source digests before bundling. Without those commits the current implementation and its answer checks still run.

```sh
control="$(mktemp -d)"
git show 7ccced1:platform/apps/events/src/node.ts > "$control/node.ts"
git show d48b1fa:platform/apps/events/src/graph.ts > "$control/graph.ts"
git show d48b1fa:platform/apps/mcp/src/brief.ts > "$control/brief.ts"
python3 -IBS scripts/sdk-graph-suite.py --controls "$control" \
  --compare docs/sdk/v1/evidence/graph-node22.json \
  --output "$control/comparison.json"
```

Check each run's answer digests, row counts, query plans, timing conditions, control identities and failure cases separately. The comparison command checks answers. The archived-result checker verifies the specific observed costs on the pinned environment.
