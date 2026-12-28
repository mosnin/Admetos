# Verification and limitations

[Architecture](README.md) · [Test protocols](experiments.md) · [Operations](operations.md) · [Machine-readable results](evidence/summary.json)

For revision 1.25 follow the [security and migration guide](assurance.md). The archived measurements below describe the specific releases, runtimes and fixtures recorded with them. Recheck the exact dependency lock, loaded packages, authority and deployment independently before rollout.

## Checking authority in the preview

The end-to-end suites in `e2e/test/mcp-clients.test.ts` and `e2e/test/demo.test.ts` exercise Field Notes through the gateway. Recheck an already used OAuth credential and access key after the membership version advances. Renew an agent credential under unchanged authority, revoke the agent, then try both tokens against approval status, record status, explicit continuation and a fresh product call. Require denial and an unchanged product write count. Accounts and gateway tests separately cover replacement authorities, closed journals and policy changes.

The ecosystem audit also substitutes isolated workspaces and product transports to measure grant and revocation behavior across different manifests. That checks the gateway and Accounts on those inputs. Each destination still needs separate live checks of its verifier, data ownership, storage transactions and operator response.

## Recorded experiments with the previous preview

**27 December 2026 · preview 0.9.0 · Linux x64.** The strongest scale result is a complete placement census of one billion synthetic profiles in a single workspace. The strongest persistence result is a four-writer SQLite trial with interruption, replay and revocation controls. The strongest integration result is an in-process installation using the real Admetos services and an independent, restartable Workers fixture. They answer different questions.

The [developer kit](kit.md) includes the same streaming JavaScript experiment and independent C++ recount. Use `node checks/sdk-census.mjs field-notes --billion` from the installed kit to regenerate all seven rows. The check drops timing and host memory from comparison, preserves the full histograms' digests and verifies every reported membership count.

## Where the billion goes

Each profile is `urn:admetos:demo:profile:<decimal counter>` in `org_example1`. The first counter is zero. The SDK computes every home, including the homes of inactive users. A full 24-bit histogram preserves empty coordinates. Three workers process disjoint contiguous ranges and add their integer arrays. The short run checks one worker against three for the first million. One million distinct organizations are a second comparison.

| Population | Prefix groups | Empty groups | Smallest | Largest |
|---|---:|---:|---:|---:|
| 5, one workspace | 4,096 | 4,091 | 0 | 1 |
| 1,000, one workspace | 4,096 | 3,204 | 0 | 3 |
| 1,000,000, one workspace | 4,096 | 0 | 185 | 296 |
| 1,000,000, distinct workspaces | 4,096 | 0 | 192 | 306 |
| 1,000,000,000, one workspace | 4,096 | 0 | 242,525 | 245,818 |
| Same billion, by home | 16,777,216 | 0 | 22 | 104 |
| 100,000 references to one record | 4,096 | 4,095 | 0 | 100,000 |

The five-member deployment should ordinarily start with **one** group. The empty groups in the comparison cost no per-group durable rows. For the billion, the mean was 244,140.625 and the busiest group held **0.687% above the mean**. The independent C++ program reproduced the complete home and group histogram digests. It also matched the first million, including every group count. The fixed cases say little about deliberately chosen or organically clustered demand.

- The SDK called `homeOf` on every profile and exercised `route` before, after and after reversing a split on every 997th profile and every member of the affected prefix. All checked addresses stayed fixed. The split changed 244,247 group labels. Its children held 122,120 and 122,127. Changing a modulo divisor from 4,096 to 4,097 changed 999,755,753 labels. Neither comparison measures a physical database move.
- The [first compiled pass](evidence/geometry-linux-x64.json) and [second pass after extracting placement](evidence/geometry-placement-v1.json) agreed on every count and histogram digest. The billion-row phases took 1,275,194 and 612,880 ms. The process high-water marks were 786,520 and 721,052 KiB. A [third pass in an offline install on Node 22.24.0](evidence/geometry-offline-node22.json) agreed on every non-timing field of the census rows. Its billion phase took 599,245 ms and the process reached 434,564 KiB. Other work and CPU scheduling differed. Use the timings to budget a repeat. They do not establish a speedup.
- The [independent recount](evidence/geometry-crosscheck.json) gives the first million profiles 8,991 units each and the other 999 million one each. That gives 0.1% of the population 90% of the demand. Across 4,096 groups the busiest handled 2,905,876 units against a mean of 2,438,964.84. No requests were sent.

## What can be fixed by subdivision

The [capacity run](evidence/capacity-linux-x64.json) streams all 16,777,216 positive home counts from the independent census into the packed SDK. These ceilings illustrate decisions under a chosen load measure. They do not prescribe quotas.

| Window | Ceiling | Decision | Busiest group after review |
|---|---:|---|---:|
| Five profiles | 8 | Keep one group | 5 |
| One billion, equal weight | 250,000 | Review 4,095 splits, yielding 4,096 groups | 245,818 |
| Same billion, weighted as above | 2,500,000 | Review 1,394 additional splits, yielding 5,490 groups | 2,499,995 |
| Same weighted window with one change allowed | 2,500,000 | Hold. The minimum change exceeds the budget. | 2,905,876 unchanged |
| All 9,990,000,000 units at one home | 2,500,000 | Hold. Even depth 24 cannot help. | 9,990,000,000 unchanged |

The weighted result leaves only five units of headroom in its busiest cell. **Do not adopt that ceiling for an operating service.** Reserve spare capacity for growth, variance, faults and recovery. A busy record needs a domain-specific ordering decision or a rate limit. A busy principal can overload its directory. An overloaded physical owner needs a separate migration or a change in workload.

`packages/sdk/test/capacity.test.ts` compares the planner with all 26 cuts over eight homes for each of 6,561 load vectors and checks 250 additional generated populations. `regroup.test.ts` compares admission after each change with a fresh recount over active work. Among 147,212 feasible starting configurations and transitions, 127,912 changes fit and 19,300 had to wait. A further 50,000 mixed operations check repeated homes, arbitrary releases and revision changes. Resetting the active counters during adoption would admit more work than the limit allows. `packages/conformance/test/sdk-layouts.test.ts` tests independent SQLite connections, restart, lost replies, stale updates, separate scopes and explicit reversal with a later revision.

### Two ceilings on the same billion

The [joint run](evidence/workload-joint.json) started with the same 4,096 groups. The limits were **244,300 profiles** and **2,500,000 weighted units** per group. Among the original groups, 1,011 exceeded the first limit only, 862 exceeded the second only, and 532 exceeded both.

| Basis for the cut | Groups | Peak profiles | Peak units | Remaining violations |
|---|---:|---:|---:|---|
| Profiles alone | 5,639 | 244,300 | 2,905,132 | 862 activity |
| Activity alone | 5,490 | 245,818 | 2,499,995 | 1,011 population |
| Both together | 6,501 | 244,299 | 2,499,995 | 0 |

The packed SDK routed every home through each proposed layout. The direct joint fold agreed with an ordered collector and a second tree reduction over 4,096 separately serialized range reports. Each represented 4,096 homes. The JSON payloads totaled 1,229,702 bytes with a maximum of 306. Reports ran sequentially in one process. The measurement excludes network framing, credentials, source collection and distribution of the question. The remaining headroom is just one profile and five units in the respective busiest groups. These example ceilings would make poor service targets.

The [child histograms](evidence/workload-ranges.json) give counts at depth 13. Python adds siblings and checks their hashes against the independent census, checks that all children fit, reconstructs each ordered report and verifies both reduction and layout hashes. `packages/sdk/test/workload.test.ts` compares the cut and actual peaks with the best of 26 partitions across 65,536 small demand vectors. It also checks 200 irregular covers and 250 single-column cases against the earlier planner.

### Routing cost and equivalence

The [Node 22](evidence/router-node22.json) and [Node 24](evidence/router-node24.json) comparisons used the same installed before and after builds. The placement module digest and `homeOf` body were identical. Each comparison checked the returned string at **every address** of four cuts, a root control, 256 full routes per layout, the number of leaves and the sum of path lengths. Tests also compare against a literal walk for 160 generated cases at every initial depth and exercise all 4,096 exceptions.

| Lookup and access pattern | Node 22 before → after, ns | Node 24 before → after, ns |
|---|---:|---:|
| One group, dispersed | 79 → 80 | 37 → 35 |
| Uniform 12 bits, dispersed | 415 → 106 | 342 → 42 |
| Joint cut, sequential | 423 → 148 | 354 → 90 |
| Joint cut, dispersed | 527 → 153 | 449 → 91 |
| Joint cut, same home | 352 → 159 | 363 → 111 |
| All 24 bits, dispersed | 390 → 160 | 373 → 104 |
| Same 24-step branch | 1,746 → 255 | 1,812 → 200 |

Entries are the median trial time divided by 262,144 lookups, rounded. After warming both versions, eight trials alternated the first implementation. A loop consumed each result. Python independently replays the access patterns and checksums. The [repeated Node 22 recount](evidence/workload-compact.json) took 11,438 ms versus 40,916 ms for the three passes including aggregation. All non-timing fields matched exactly. The host was shared. These are local measurements on one processor core, excluding identity hashing, network, policy, persistence and service overhead.

Construction and residency matter too. The first joint construction took 7.95 → 2.11 ms on Node 22 and 10.79 → 7.25 ms on Node 24 with modules already loaded. Median repeated construction took 520 → 628 μs and 603 → 454 μs respectively. Batch estimates of retained heap and array buffers fell from about 102 KB to 24 KB per joint router on both runtimes. The deep chain went from 1.5 KB to 5.5 KB. Its repeated construction took 6.2 → 12.6 μs on Node 22. These estimates exclude the already populated, shared dictionary of up to 4,096 spellings. Treat differences on tiny layouts and single cold samples as indicative only.

## Inside the busiest home

The [ordered survey](evidence/ranges-billion-node22.json) used the same billion profiles. It computed the home histograms, revisited records in the selected homes and then used the installed count directory on **every address**. The direct result matched the assigned sizes of all 4,096 positions. The [independent reader](evidence/ranges-billion-independent.json) reconstructed the decisions with C++ and Python. Separate [peak trials](evidence/range-peak-billion-node24.json) and an [independent pricing calculation](evidence/range-peak-billion-independent.json) used the ordered ranks of the popular profiles. See [the algorithms](ranges.md) and [replay instructions](range-checks.md).

Two more single-worker runs on 27 December used the same inputs. The [second Node 22 directory pass](evidence/ranges-billion-node22-repeat.json) and [Node 24 directory pass](evidence/ranges-billion-node24.json) each checked all one billion addresses. Both matched the entire independent directory result. The [Node 22 peak calculation](evidence/range-peak-billion-node22.json) and [second Node 24 peak calculation](evidence/range-peak-billion-node24-repeat.json) also matched every independently selected bound and neighboring key. Peak process memory for the new directory passes was 377,744 and 526,312 KiB, for the peak solvers 309,144 and 391,276 KiB. The host was shared. Avoid treating timing differences between those runs as a runtime ranking.

| Plan for 4,096 positions | Largest count | Largest weighted activity |
|---|---:|---:|
| Existing depth-12 groups | 245,818 | 2,905,876 |
| Target cumulative count, whole homes | 244,210 | 2,905,177 |
| Target cumulative count, exact records | 244,141 | 2,905,180 |
| Minimize peak count | 244,141 | 2,896,191 |
| Target cumulative activity, whole homes | 301,426 | 2,452,347 |
| Target cumulative activity, exact records | 301,464 | 2,447,566 |
| Minimize peak activity | 300,066 | 2,442,955 |

The exact count survey inspected 247,306 records in 4,083 homes. Each position held 244,140 or 244,141 profiles. The exact activity survey inspected 248,356 in 4,094 homes. The lowest possible peak activity is **2,442,955** under free ordered placement. At 2,442,954 the 4,096 longest affordable prefixes still leave 11,552 records. Giving priority to activity can increase the record peak by more than 20%. Each objective needs its own limit.

The [small comparison](evidence/range-peak-cuts.json) checked 21,844 sequences of length one to seven, weights one to four and eight writer budgets. The nearest boundary at record resolution reduced peak in 139,025 cases, tied in 35,469 and increased it in 258. In 12,835 it exceeded the attainable minimum. Separate free-peak calculations from both index types matched direct enumeration for every case. These frequencies concern the enumerated population alone.

### What a movement budget buys

Renumbering ordered positions after going from 4,096 to 4,097 equal-count targets changes the ordinal of 499,999,744 records. With the existing 4,096 depth-12 boundaries preserved, an activity review with one additional writer can improve the peak by replacing the writer of 244,836 records. Keep physical identities distinct from those ordinals.

| Maximum positions | Affected-record cap | Positions used | Records affected | Peak activity |
|---|---:|---:|---:|---:|
| 4,096 | All | 4,096 | 0 | 2,905,876 |
| 4,097 | All | 4,097 | 244,836 | 2,905,132 |
| 4,608 | 1,000,000 | 4,100 | 977,152 | 2,869,449 |
| 4,608 | 10,000,000 | 4,136 | 9,769,387 | 2,770,722 |
| 4,608 | 125,001,978 | 4,607 | 124,758,501 | 2,598,858 |
| 4,608 | 125,001,979 | 4,608 | 125,001,979 | 2,598,730 |

[Node 22](evidence/growth-billion-node22.json), [Node 24](evidence/growth-billion-node24.json) and the [independent heap calculation](evidence/growth-billion-independent.json) agreed across 54 windows, including both adjacent keys for each new boundary. The [small migration comparison](evidence/growth-order-node22.json) priced every permitted refinement in 106,095 requests. In 40,524 the movement cap cost peak capacity. Optimizing the installation order at the same depth reduced record copies from 117,671 to 117,030, improving 626 requests. The [size trial](evidence/growth-size-node22.json) checks the bounded fallback and exact prices through 65,536 positions with a compressed input of `2^53 − 1` units.

The [pressure grid](evidence/range-pressure-node22.json) examined 47,872 changes with existing reservations. Of those, 21,096 fit. Deciding from the previous counters would have accepted 3,807 unsafe changes and withheld 2,799 feasible changes. The test recalculated charges after 118,784 releases.

### Record copies and actual rows

The [physical trial](evidence/growth-move-node22.json) and [second runtime](evidence/growth-move-node24.json) used all 104 records at home 198738. A person and an agent each made 52 changes. The original writer held 367 rows before headers, including 260 scheduled rows. A movement cap of 103 stopped subdivision. At 104 the seven-step schedule produced eight writers of 13 records each. The maximum depth was three. It copied 312 records and 1,134 rows in the committed transactions. The eight live files held 388 data rows before retirement and delivery.

The test killed a disposable child after 110 copies, another after 370 copies before commit and a third after commit. On reopening, the first two left the original writer intact. The third left a retired parent and two children with 185 rows each. An independent Python process followed all seven retained decisions, compared the contents and schedules with the original and checked 15 tree files plus four unused files. All 104 original requests replayed, other principals missed every private receipt, prepared receipts retired and all 104 events reached the test bus. This covers forced process loss with one supported local storage configuration.

### Repeated and dense activity

The [Node 22](evidence/growth-reuse-node22.json) and [Node 24](evidence/growth-reuse-node24.json) comparisons each used four fresh processes in alternating pairs. We rebuilt the inputs and [repeated on 22](evidence/growth-reuse-node22-repeat.json) and [on 24](evidence/growth-reuse-node24-repeat.json). All sixteen processes produced the same 54 windows. Reusing one index per weighting reduced reads from 53,973,621 input rows over 54 scans to 1,999,023 rows over two scans. The latter include one uniform row. The weighted input coalesced into 1,998,043 maximal runs. Time and memory include work outside planning. Only decision equivalence and source reads are stable comparison criteria.

The [dense experiment](evidence/dense-billion-independent.json) assigned a different weight to every pair of neighbors. The actual file contained one billion bytes and represented 127,492,449,952 activity units. Free placement peaked at 31,126,172 units with 4,096 positions and 31,118,573 with 4,097. The original depth-12 groups peaked at 31,352,419. With 512 additional positions under retained boundaries the peak reached 31,202,606 at a cost of 125,387,777 affected records. Every cut, load and failed threshold matched the independent reader.

| Installed index | Build | Whole trial | Process peak | Page rereads |
|---|---:|---:|---:|---:|
| [Node 22](evidence/dense-billion-node22.json) | 19.04 s | 46.83 s | 267,920 KiB | 183,160 |
| [Node 24](evidence/dense-billion-node24.json) | 15.77 s | 35.16 s | 300,956 KiB | 183,160 |

Each initial scan read 244,141 pages. The directory contained 9,765,648 bytes of totals and checksums. The numeric cache held at most 8 MiB. There were 20,874 cache hits. The trial includes independent verification of the input bytes, per-writer totals, key checks and 18 queries. It starts with a generated weight file, a home census and selected key data. It excludes export creation, database ordering, remote I/O and actual migration. Machine and filesystem caches were uncontrolled. These observations cannot predict serving throughput.

## How long should a group stay open?

[Capacity over time](history.md) defines the three prices, four strategies, proof, representation limits and exact day totals. The [Node 22](evidence/history-node22.json) and [Node 24](evidence/history-node24.json) installations matched. The smaller imports on [22](evidence/history-light22.json) and [24](evidence/history-light24.json) reproduced all recorded outcomes except for elapsed time.

`scripts/sdk-history.mjs` compared hindsight with a dynamic program whose states were **whole cuts**. It tried all feasible next cuts at every interval. It also checked the delayed rule against the union of recent requirements at every step, including the initial state.

| Maximum depth | Valid cuts | Initial cuts | Intervals | Price triples | Cases |
|---:|---:|---:|---:|---:|---:|
| 1 | 2 | 2 | 6 | 4 | 512 |
| 2 | 5 | 5 | 4 | 4 | 12,500 |
| 3 | 26 | 1 root | 3 | 4 | 70,304 |

Across 83,316 cases the delayed rule beat immediate tracking 33,964 times and cost more 13,817 times. It cost more than twice hindsight in 14 cases. All 14 inherited splits. All cases obeyed the bound with the initial allowance. The frequencies reflect enumeration of these particular trees, lengths and prices. They give no probability for a real application.

The six simulated days use the two level-13 histograms. Each interval has a required grouping. Direct sets checked each decision for immediate tracking, retaining everything and delaying. A two-state recurrence per prefix checked the minimum cost. `scripts/sdk-evidence.py` independently recomputes the recorded counts for all four strategies using integer bit sets. In a separate encoding case, two sets of 4,096 exceptions at depth 14 fit individually. Keeping both required an extra 8,192 cells after rounding up to depth 15.

The depth-24 test required all 16,777,216 cells every eighth interval and one cell otherwise for 4,096 intervals. With prices 1, 5 and 3, delaying and keeping everything each cost 68,803,358,715. Hindsight retired after the final peak and cost 68,736,249,855. The runner checked analytic totals using the 16,777,215 possible internal prefixes. This models a change in admission capacity. No workers were provisioned.

## A rolling deployment can exceed both endpoints

The [installed Node 22 run](evidence/fleet-node22.json) and [Node 24 run](evidence/fleet-node24.json) evaluated 12,500 small windows and 32,500 budget cells. They agreed with the independent Python occupancy reconstruction on totals, workspace peaks, cell peaks, which prefix comes first and the number of cells exceeding three simultaneous reservations. Under exclusive handoff, 332 of 3,125 windows had a higher rolling peak than both endpoints. Of those, 236 exceeded three only during the transition. The amended replay found a [two-stage proposal](fleet.md) for all 236, with identical intermediate inventories and both waves within limits.

For a larger synthetic case the joint demand study selected 1,206 left-half and 1,199 right-half splits. Two groups of 2,048 gates exchanged those extra splits. Each position could use 128 total slots, 32 in one workspace and one per local cell. The fixed budget checked 524,288 total slots, 131,072 in one workspace and 6,144 in a depth-12 cell.

| Live configuration | Total bound | Workspace bound | Peak in one cell | Cells that could exceed the cap |
|---|---:|---:|---:|---:|
| Either complete endpoint | 524,288 | 131,072 | 6,144 | 0 |
| Independent exclusive replacements | 524,288 | 131,072 | 8,192 | 2,405 |
| All old and new gates allowed together | 1,048,576 | 262,144 | 12,288 | 4,096 |
| Either stage through the uniform cut | 524,288 | 131,072 | 6,144 | 0 |

A single uniform intermediate fleet has a peak of 4,096 in each cell. Each stage's bound also covers the more permissive endpoint. Different prefixes can reach their peaks at different times. These are simultaneous reservation limits under stated assumptions. They leave no headroom at the chosen ceiling. The planner cannot enforce a fleet inventory, an external process fence, a completion barrier or a remote workload's lifetime.

The one-position case charged three outstanding requests, stopped admitting new ones and waited for a routed request, an identified request and a pending credential check to finish. A test with a duplicated position exceeded the reviewed budget. For the arithmetic boundary, a 667-byte compressed description represented two possible generations of a million identical gates under 16,777,216 budget cells. It exposed all cells one unit over a deliberately tight limit. A 1,247,867-byte case exercised 65,536 explicit local splits. The two runs took 388 and 316 ms for this last review. Peak process RSS across all cases was 160 and 211 MiB respectively. These single observations include runtime effects and exclude actual process startup for the represented fleet.

After installation run `node checks/sdk-fleet.mjs field-notes` at the kit root. It includes the staged checks after the timed enumeration. The release smoke test compares the reproducible fields and disregards wall time, host memory and runtime version.

## Writes, duplicates and interruption

Four worker threads opened independent SQLite connections with WAL, FULL synchronous commits and a 15 s busy timeout. One configuration used one file. The other used four, selected by the top two home bits for the whole trial. Each worker started behind a barrier. The workload used real transaction, record, receipt, erasure index and outbox code. Validation, digest computation, contention and persistence count toward the timings. Gateway, directory, network, replicas and event publication are outside this measurement.

The [four paired trials](evidence/owners-paired-linux-x64.json) alternated which configuration ran first. Values below are medians of the four per-trial observations, with the low and high in parentheses. Each independent round had 20,000 new records. Percentiles were measured within each trial.

| Independent records | One file | Four files |
|---|---:|---:|
| Calls per second | 691.21 (668.92–731.01) | 1,214.33 (1,133.66–1,262.05) |
| p50, ms | 1.30 (1.28–1.40) | 2.05 (2.02–2.19) |
| p95, ms | 19.91 (14.92–20.11) | 8.14 (7.25–9.83) |
| p99, ms | 81.66 (81.59–105.40) | 21.36 (20.98–23.23) |

Four files reduced tail latency and improved throughput in this workload. The median call took **longer**. Neither result predicts another host, a hot key or a remote service.

Across independent writes, duplicate deliveries and version races there were **224,000 calls**. Recounting after closing the connections gave 176,000 commits, 24,000 same-receipt replays and 24,000 precondition failures. Four deliveries of one intent produced one event. Four competing version-zero writes produced one winner. Terminating a writer between statements left zero record, operation and event rows. Terminating just after commit left exactly one of each. A reader recovered the original result. Work admitted before withdrawal and regrant could not commit. These are process failures on a local filesystem. Power loss and loss of the host were not simulated.

The [pre-binding trial](evidence/owners-before-intent.json), [bound-receipt trial](evidence/owners-linux-x64.json) and [first indexed trial](evidence/owners-indexed-linux-x64.json) preserve the development sequence. The first indexed measurement overlapped other compilation. The row checker was corrected to count the newly added erasure index separately from queued events. The paired trials use the corrected checker.

### How much space can bounded retention save?

The [Node 22](evidence/retirement-node22.json) and [Node 24](evidence/retirement-node24.json) installations each made 8,192 changes to 32 records under four policies. People made half the changes and agents the other half. The test used SQLite 3.54.1, 4,096-byte pages, rollback journals, full synchronous commits, no automatic vacuum and no outbox. The synthetic clock advanced one millisecond per change. Scheduled evidence was eligible after 1,024 clock ticks. The rolling case swept every 128 changes in pages of up to 128. These intervals exercise the algorithm and carry no recommendation for production.

| Policy | Peak active operations | Payload after writes, bytes | File after writes, bytes | File after offline compaction, bytes |
|---|---:|---:|---:|---:|
| Ordinary 32-character keys | 8,192 | 6,173,238 | 9,129,984 | 7,622,656 |
| Prepared, no deadline | 8,192 | 6,763,062 | 10,579,968 | 8,839,168 |
| Prepared, delayed cleanup | 8,192 | 8,408,374 | 15,482,880 | 20,480 |
| Prepared, rolling cleanup | 1,152 | 1,055,894 | 2,248,704 | 20,480 |

Payload counts UTF-8 keys, values and queue names. It excludes SQLite overhead, the indexed timestamp column and file slack. The rolling case ended its write phase with 1,024 receipts and 512 extra pointers for people. Delaying maintenance cost more than permanent receipts on this trace. The second phase reopened each file and drained all eligible rows. Both scheduled cases retained exactly 32 records at version 256 and 5,046 payload bytes. **Neither file shrank after deletion.** The last column follows a separate offline `VACUUM`. Production owners must independently review locks, workspace, backups and erasure obligations.

On each run Python reconstructs the lengths and ordered record digest from the input schedule. The two runtimes matched on every count and file size. On each scheduled file, all 33 sampled replays and all 33 attempts to reuse a key at the current position failed. Both permanent variants recovered the original 33 receipts. Separate tests exercise publication, identity changes, cancellation, controlled erasure, an interrupted page, a missing record and a physical split with prepared operations. The storage experiment excludes caller attempts, policy, subscriptions, backup retention, delayed first use and external effects.

## A real physical subdivision

The [handoff run](evidence/handoff-linux-x64.json) began with a dedicated file and five records, grew to 4,102 records, committed a deletion and retained one refused notification. The source contained 4,103 operations, 4,103 queued or dead events and five local access rows. The test stopped a separate process with `SIGKILL` after staging both destinations. It interrupted another run immediately after the engine reported commit, before an application reply. The parent reopened all files and ran SQLite integrity checks.

| Stop point | Parent data rows | Left | Right | Decision |
|---|---:|---:|---:|---|
| Before the multi-file commit | 12,313 | 0 | 0 | Parent active |
| After the multi-file commit | 0 | 6,175 | 6,143 | Two children, five access rows in each |

After two more splits, the four leaves held 1,041, 1,015, 1,026 and 1,020 records. The separate Python check reconstructed these counts and the placement of the deletion from the exact user ids. Every original row was compared by key, value, queue and time. The five access rows now occupied 20 slots. All 4,101 still-authorized original receipts were readable. Forty-six repeated calls returned the same receipt. Updating one of the two colliding records left the other's version unchanged. The new owners finished one erasure and published all 4,104 event ids including a redrive and a new change. The publisher used a local recorder.

The [physical owner procedure](owners.md) uses DELETE journals and FULL or EXTRA sync. The experiment used FULL. `e2e/test/sdk-owners.test.ts` also checks both Node SQLite and `better-sqlite3` with competing decisions, schema drift, unsupported data, a missing index, malformed schedules, a stale handle and WAL refusal. The observed outcomes are for a process interruption on one local filesystem. They establish no guarantee about an actual power cut, a replica or a backup restored under the old identity.

## Returning from eight writers to one

The [fixed return](evidence/contraction-node22.json) and [priced return](evidence/contraction-plan-node22.json) start with the same 104 records from home 198,738. A person and an agent create 52 records each. Seven local subdivisions produce eight writers. Seven joins reconstruct the original coverage under fresh identities. The priced variant obtains a read-only inventory, checks each proposed price at commit and compares with the retained decisions. The [Node 24 priced return](evidence/contraction-plan-node24.json) and [fixed return](evidence/contraction-node24.json) reproduced the corresponding Node 22 outcomes.

| Point where the child process stopped | Non-header rows at left | At right | At destination |
|---|---:|---:|---:|
| During the copy, after 110 inserts | 185 | 185 | 0 |
| Immediately after the first source deletion | 185 | 185 | 0 |
| Immediately before commit | 185 | 185 | 0 |
| Immediately after commit | 0 | 0 | 367 |

Each join keeps both retirement reports. A separate Python reader checked 29 SQLite files, seven empty staging files among them. It reconstructed all 14 retirement reports from the files and checked record ownership, grants, queued work and operation placement against the source. The final 367 rows matched the original data and schedules. All 104 receipts survived. The other principal missed all 104. All 104 replays returned the original receipts and each pending event was stored once by the recording bus. Three additional stops occur during the original growth. The comparison covers process exits, two local SQLite drivers in integration tests and rollback journals on one host. It cannot establish durability after power loss, alias safety on untrusted paths or distributed ownership.

### Cost of shrinking the example

Each additional writer receives a copy of the installation, one agent row and one membership row. Their combined price is 581 bytes per writer. The installation alone costs 316 bytes in the fixture. Assume each refresh replaces just that observation with one of the same length at every remaining writer.

| Active writers | Bytes copied to reach this cut | Bytes avoided per refresh | Refreshes to cover copies | Including an eventual split back |
|---:|---:|---:|---:|---:|
| 8 | 0 | 0 | — | — |
| 7 | 51,923 | 316 | 165 | 331 |
| 4 | 207,734 | 1,264 | 165 | 331 |
| 3 | 311,004 | 1,580 | 197 | 396 |
| 2 | 414,306 | 1,896 | 219 | 439 |
| 1 | 620,297 | 2,212 | 281 | 563 |

The full return copies 1,113 rows. Reversing those joins at unchanged sizes would copy 1,134 rows and 624,364 bytes because each split duplicates shared state. Divide total copied bytes by the refresh saving and round up. The resulting interval counts illustrate the price of a short quiet period. They exclude service overhead, headers, locks, backups, CPU time, network traffic and the availability cost of a maintenance window. A different storage engine or refresh policy changes the answer.

### How the split history affects the same billion records

Hold the measured address histogram and activity ranks fixed. Use 65,536 consecutive regions of 256 homes. Build them in a balanced tree of depth 16 or peel off one region at a time to depth 65,535. The [independent calculation](evidence/contraction-billion-independent.json) uses a queue of available siblings. The package uses the ancestry and ordered prices. Both [balanced](evidence/contraction-billion-balanced-node22.json) and [chain](evidence/contraction-billion-chain-node22.json) histories have identical addresses, boundaries, writer loads and aggregate population. The experiment **prices synthetic movement**. It creates no billion-row SQLite database.

Assume one 192-byte row per record and three shared rows totaling 640 bytes per writer. Each of the first million ids carries 8,990 extra activity units. For the capacity row below, bound the two inputs by `ceil(population / 2,048)` exclusive rows plus both shared copies, and the destination by the greater of the busiest original writer and `ceil(activity / 1,024)` units.

| Observation | Balanced | Chain |
|---|---:|---:|
| Available first joins | 32,768 | 1 |
| Record copies to leave 4,096 writers | 4,000,000,000 | 28,800,868,173,206 |
| Record copies to leave one writer | 16,000,000,000 | 32,767,986,971,064 |
| Writers left at one aggregate input image of 192,041,943,040 bytes | 32,767 | 65,176 |
| Writers left under the capacity limits | 3,057 | 65,505 |

A full return with the chain costs about 2,048 times as many record copies. Every record pays once per ancestor on its route, even at a shared home. Both shapes finish by removing the same 41,942,400 duplicate shared bytes. [Node 24 balanced](evidence/contraction-billion-balanced-node24.json), [Node 24 chain](evidence/contraction-billion-chain-node24.json) and the [million-record control](evidence/contraction-million-independent.json) have separate reports. The independent reader checks the complete ordered step digest, including each original interval, unit count, record count and destination byte price.

### Checking all small returns

The [installed reader](evidence/contraction-orders-node22.json) reconstructs all 625 ordered binary trees with two to eight leaves at one home. Across 7,593 reachable intermediate cuts and 5,913 complete orders only 10,213 of 27,952 neighboring pairs are siblings. At eight leaves 120 of 128 visible boundary sets admit different choices depending on the original splits. A [maximum-depth check](evidence/contraction-depth-node22.json) exercises both recovery methods through 131,070 unique decisions and 196,605 reports. It checks every leaf binding, 262,144 point lookups and the restored root. The [second runtime](evidence/contraction-depth-node24.json) agrees.

For [copy prices](evidence/contraction-prices-node22.json) a separate dynamic program distributes a requested number of moves between the left and right child. It prices a full return only after both complete. With two to six leaves, 64 trees, three possible private byte weights per leaf and five constraint profiles, [both runtimes](evidence/contraction-prices-node24.json) agree on 172,440 reviews. Every legal stopping count and 1,359,020 budget choices match, including one byte below every positive breakpoint. See [planning and recovery](contraction.md) for the general argument and [reproduction](range-checks.md) for the commands.

## Moving product data to a different workspace

The [archive profile](portability.md) follows dimension 11 of `docs/benchmark.md`. Recreate application state in an empty workspace and check it with ordinary tools. The five-note starter exercises its only kind. A two-kind test calls the SDK application over MCP using a person and two authorized agents across the workspaces. It creates, deletes and recreates a subject, retains a different deletion, confirms exact values and versions, then edits only the destination. Both SQLite drivers also cover a kind without data, old installation keys, same-second credentials, malformed rows and refusal before opening any source. The ecosystem benchmark still needs the full product routes and per-kind card runs.

### A different home for the same name

Take all 104 profiles at home 198,738 in `org_example1`. The [Node 22](evidence/archive-move-node22.json) and [Node 24](evidence/archive-move-node24.json) runs used actual app handlers, 52 records each for a person and an agent. One source and the eight writers after seven splits produced the same **9,718 bytes**. Python independently constructed the complete expected file and inspected the destination.

The name alone does not determine placement. Recomputing the 104 addresses in `org_example2` gave 104 distinct homes. For these same profiles the independent check and packed SDK found the following distribution.

| Prefix bits | Original groups used | Destination groups used | Largest destination group |
|---:|---:|---:|---:|
| 0 | 1 | 1 | 104 |
| 4 | 1 | 16 | 10 |
| 8 | 1 | 82 | 3 |
| 12 | 1 | 101 | 2 |
| 16 | 1 | 104 | 1 |
| 24 | 1 | 104 | 1 |

This change reflects a new workspace identity. Ordinary subdivision inside one workspace left every home unchanged.

| Process stopped | Records staged | Rows on reopen | Observation |
|---|---:|---:|---|
| During copy | 51 | 1 | Original empty header |
| Immediately before commit | 104 | 1 | Original empty header |
| Immediately after commit | 104 | 107 | Header, installation, private decision and 104 records |

No access rows, operations or events came from the source. Both unadmitted readers and both callers presenting their original workspace were refused. Newly authorized readers recovered all 104 product values. All 104 former receipts were absent. This is process interruption on local Linux with a rollback journal. It leaves power loss and coordinated regional recovery open.

### What a complete file can still miss

The [registered checks](experiments.md) included a finite independent study. Its transaction model reached 26 states and 45 transitions, with 24 distinct future behaviors. Nine variants allowed a wrong outcome, including missing a deletion, acting after withdrawal, replaying after an uncertain response and transferring extra rights or history. The state bounds and assumptions limit these results.

In a second check, allow two homes, up to eight ordered names and one optional subdivision of the first home. Given `n` names, first choose the subset at that home and then a prefix of that subset. This yields `2ⁿ + n·2ⁿ⁻¹` assignments for positive `n` and one for zero. A sorted merge agreed over 2,304 assignments and 13,824 reply orders. At eight names, 1,235 of the 1,280 assignments changed order under simple concatenation. A dynamic program and enumeration agreed on home and writer movement across 2,051,034 ordered pairs. These are small abstract arrangements. The exact 24-bit routes are checked separately.

At six fixed names, each with two possible live values or a deletion, there are 729 logical results. Different contents had matching counts in 127,176 ordered pairs. Even matching the positions of every deletion left 14,896 pairs. The first reconstruction code checked every value but still accepted another valid snapshot with the same data. Four of 16 file tests failed this control. Once the source header and actual new grant became part of a durable observation, both empty and populated cases rejected the alternative.

A separate two-choice model varied source workspace, snapshot, schema, app, destination, root, Accounts installation, scopes, grant and contents. Without private evidence the 1,024 populated cases produced only 128 distinguishable groups based on the recovered product and plan fields. Removing contents gave 512 empty cases and 32 groups, since no row showed the schema. All cases were distinct after including the hidden fields. A production operator must still bind the database to the original decision outside the file.

### A stream larger than the process

This [replay](range-checks.md) used a 60 MiB V8 heap limit and one or 512 SQLite writers. Every writer held seven 192 KiB fields and a deletion. The 512 first fields totaled 96 MiB. Across 2,059,686 candidate names the generator selected 4,096 that alternated through every writer eight times in logical order. The sources were filled with synthetic rows directly to isolate the reader. The separate 104-profile trial above used real application writes.

| Installed build | Open sources | Product records | File bytes | Peak process RSS, KiB |
|---|---:|---:|---:|---:|
| [Node 22](evidence/archive-size-one-node22.json) | 1 | 8 | 1,377,061 | 100,772 |
| [Node 24](evidence/archive-size-one-node24.json) | 1 | 8 | 1,377,061 | 83,724 |
| [Node 22](evidence/archive-size-wide-node22.json) | 512 | 4,096 | 704,974,469 | 250,564 |
| [Node 24](evidence/archive-size-wide-node24.json) | 512 | 4,096 | 704,974,469 | 228,732 |

The scan and export each returned exactly 4,096 keys and 4,096 values from SQLite. At most 512 of those keys were awaiting their value. This counts successful row reads at the adapter, excluding end probes and metadata. The record review checked every position during scan, export, verification, import and readback. A ceiling one byte short was refused. Python independently checked the file, routing order, values, deletions, edit and storage versions, private decision and destination rows. File length and both digests agreed across runtimes.

The measurements include the Node process and SQLite with a requested 96 KiB page cache per connection and memory mapping disabled. They exclude the system page cache and independent Python process. Peak memory still grows with open files, per-connection caches, application validators and buffers. The largest file exceeded the measured Node peak on both runs. This is a working set test with synthetic rows. A single transaction on a new writer still limits destination size and recovery time.

## Publisher request counts

The [delivery experiment](evidence/delivery-linux-x64.json) committed 4,096 independent changes for each workload. Each trial started from a copy of the same closed SQLite files for that workload. The public publisher drained up to 100 events per sweep. The columns count **machine token and publish calls combined** against an in-process recorder. Every trial checked 8,192 individual grants and confirmed all 4,096 distinct ids in due order within each owner.

| Workload | One per request | Up to 16 | Up to 100 |
|---|---:|---:|---:|
| One workspace on one owner | 8,192 | 572 | 82 |
| One workspace on eight owners | 8,192 | 576 | 92 |
| Two alternating workspaces on one owner | 8,192 | 8,192 | 8,192 |

The one-workspace, one-owner trial at width 100 used 41 token requests and 41 publishes. The largest body was 43,712 bytes. The alternating run shared no requests. A single permanent refusal can affect every envelope in the request. At width 100 an operator may have to resolve 100 dead letters together. Single-event isolation remains the default.

This count experiment used memory journals with sync disabled, skipped service latency and did not measure durability or downstream work. In a separate integration, the actual in-process Events service accepted two versions, lost its first reply and accepted the retry with the same ids. It queued one fan-out per id. The conformance tests additionally cover incomplete and reordered responses, per-record withdrawal, expiry while another worker makes progress and isolated redrive.

## How many owners have to wake?

The [Node 22](evidence/alarms-node22.json) and [Node 24](evidence/alarms-node24.json) replays agree on every count. Each used the packed SDK and two separate experiments.

**Interruption.** A parent reopened the same on-disk SQLite owner after four `SIGKILL` interruptions. WAL and `synchronous=FULL` were enabled. A test host persisted its one timer and delivery obligation, a test receiver recorded the event id, and the SDK used real record, receipt and outbox code. Each used separate local transactions. The clock advanced to the next deadline. Times below are logical offsets in seconds.

| Stop immediately after | Time | Confirmed timer | Outstanding handler | Event due | Receiver submissions |
|---|---:|---:|---|---:|---:|
| Record commit, before scheduling finishes | 0 | 30 | No | 0 | 0 |
| Host takes the alarm, before the handler | 30 | None | Yes | 0 | 0 |
| Receiver accepts, before local acknowledgement | 30 | 60 | Yes | 120 | 1 |
| Settlement commits, before handler return | 120 | 150 | Yes | None | 2 |
| Final recovery | 120 | None | No | None | 2 |

The first retry saw the outstanding lease and sent nothing. At expiry it submitted the same event id a second time. One record version and its receipt survived all four stops. A fifth stop on a separate, unguarded writer left a due event with neither timer nor handler. Private `repair()` restored delivery. This checks local process loss. It assumes the host can preserve or retry each invocation, duplicate receiver submissions can be reconciled by id and the storage survives. It does not simulate a power failure or prove delivery by any external service.

**Sparse bursts.** Each row starts with only the named profiles. Jobs all arrive before the first firing. Compare three different fixed physical bindings for the same addresses. In-memory SQLite was emptied between independent actors. One custom indexed queue uses up to 32 jobs per wake, a ten-millisecond yield and a 30-second recovery guard. This isolates scheduling from record processing and network time.

| Jobs and target profiles | Owner bits | Owners touched | Busiest owner, jobs | Wakeups | Most pages at one owner |
|---|---:|---:|---:|---:|---:|
| 5 on 5 | 0 | 1 | 5 | 1 | 1 |
| 5 on 5 | 24 | 5 | 1 | 5 | 1 |
| 65,536 on 65,536 | 0 | 1 | 65,536 | 2,048 | 2,048 |
| 65,536 on 65,536 | 12 | 4,096 | 34 | 4,097 | 2 |
| 65,536 on 65,536 | 24 | 65,406 | 2 | 65,406 | 1 |
| 65,536 on 32 | 12 or 24 | 32 | 2,048 | 2,048 | 64 |
| 65,536 on 1 | Any tested | 1 | 65,536 | 2,048 | 2,048 |

Across all 12 cases, each job and each firing read the timer twice. Each owner set it once plus twice per page and cancelled once when idle. These counts are specific to a burst with no overlapping wake, errors or network work. The evidence checker independently reconstructs the address histograms, page counts and timer operations. A sparse trace activates only owners with work. A wider split can save serial pages but add many more timers. Changing an admission group alone cannot move a job.

**Native runtime.** Miniflare ran the starter's private actor on SQLite-backed Durable Objects with a real alarm handler and a test publisher. Five saves, including a prepared key, caused six submissions in pages of at most four. A missing first acknowledgement repeated just that id. The timer returned to idle with no further tool call. The private observation endpoint returned 404 at ingress. Local emulation cannot establish provider availability, cost or alarm precision.

## Access and participation

- [Membership experiment](evidence/directory-linux-x64.json). Five thousand people and five thousand agents each visited four of 64 record partitions. Each of the 40,000 checks matched the expected decision. There were 10,000 roster rows across 64 directory partitions, zero replicated membership rows at record owners and 129 installation rows including the source. The 640,000 full-replica figure is calculated. One principal repeated 1,000 times hit one home 1,000 times. Deployment still has to pay for the lookup, trusted roster updates, clock error, expiry and loss of availability.
- `e2e/test/demo.test.ts` exercises registration, grant, agent token exchange, list, call, a lost reply, authorized readback, event publication and removal. A reviewed edit runs once. Changing the proposed content fails. A new agent turn with the same operation observes it. The test uses local instances of Accounts, gateway, app and Events. No live model or external organization participates.
- `e2e/test/sdk-owner.test.ts` uses Miniflare, SQLite-backed Durable Objects, private roster and record bindings, concurrent requests, pressure, a reversible split and a fresh runtime on retained storage. The local fixture cannot establish hosted latency, quotas, regional behavior or recovery guarantees.
- The generated project runs the manifest CLI, strict applicable app checks and ten delivery cases against its publisher. Non-applicable rules are printed individually. Passing the sample establishes neither a product's access policy nor its eligibility for listing.

### How often could both checks stay on the same machine?

The [placement guide](directory.md) compares the record and directory homes for five people, a million and a billion. Use one `demo` workspace, `org_example1`. Person `i` has id `usr_` followed by nine decimal digits and reads profile `i`. Each group of 100 consecutive people shares one admitted agent with id `agt_` and 16 hexadecimal digits spelling the zero-based group number. That agent also reads each profile in its group. The final partial group has one agent. This is a synthetic contact count with no authentication or actual service reads.

The installed [Node 22](evidence/locality-million-node22.json) and [Node 24](evidence/locality-million-node24.json) million-person pass agreed with the [independent calculation](evidence/locality-million-independent.json). The [five-person control](evidence/locality-five-independent.json) includes the partial agent group. The [independent billion pass](evidence/locality-billion-independent.json) counted all two billion contacts. Its record marginal matches the earlier census cell for cell. It placed a billion people and ten million distinct agents. The most populated principal home held 103 identities and 7,532,906 homes had at least one person and one agent.

The installed SDK also completed the full population on [Node 22.24.0](evidence/locality-billion-node22.json) and [Node 24.22.3](evidence/locality-billion-node24.json). Each produced the same profile, person, agent and contact digests and all five sets of counts as the independent program. These Linux x64 processes took 4,311 and 5,260 seconds and reached 428,528 and 457,708 KiB peak resident memory. They ran alongside other work. These observations describe counting, with fixed-size histograms and no per-user data retained. They cannot predict the service's memory, request latency or relative speed on these runtimes.

| Directory and record groups | Pairs used out of all possible | Same prefix | Greedy | Highest local count | Moves with one spare |
|---|---:|---:|---:|---:|---:|
| 1 | 1 of 1 | 2,000,000,000 | 2,000,000,000 | 2,000,000,000 | 0 |
| 4 | 16 of 16 | 500,011,349 | 500,019,108 | 500,040,551 | 3 |
| 64 | 4,096 of 4,096 | 31,250,201 | 31,337,320 | 31,349,602 | 64 |
| 512 | 262,144 of 262,144 | 3,906,441 | 4,027,509 | 4,036,345 | 515 |
| 4,096 | 16,777,216 of 16,777,216 | 489,357 | 644,491 | 652,556 | 4,100 |

At depth 12 each of the 16,777,216 pairs received at least 23 personal and 23 delegated reads. The largest pair had 182 total. The matching-prefix count divides into 244,390 personal and 244,967 delegated. The busiest directory group saw 504,661 checks versus 491,636 at the busiest record group. Whole-group pairing cannot rescue a single busy principal.

**How to verify an assignment.** Suppose there are `k` positions. Give a possible placement `(k + 1) × contacts` points plus one if the position is unchanged. The most any assignment can earn for ties is `k`. Maximizing this integer score therefore selects maximum local contacts and then minimum groups moved. A C++ assignment solver supplies a permutation and prices for every row and column. The Python checker verifies that the prices sum to at least the score at each intersection, with equality at each selected pair. Adding the inequalities along any permutation charges every price once. No other permutation can earn more.

Taking the smaller of row and column maxima sums would allow 658,270 local checks at depth 12. Only 652,556 are attainable. On all 528 binary matrices of order two and three, greedy assignment missed the maximum in 142. The marginal bound was loose in 18. The programs also check weighted and empty cases and three invalid certificates. The [reproduction procedure](range-checks.md) regenerates the assignment and verifies every selected move.

The depth-12 optimum moves 4,096 groups in four nontrivial cycles. With one eligible temporary position each cycle costs its length plus one. The first step frees a place, the intermediate steps fill vacated positions and the last brings the staged group back. A finite placement model confirmed all 153 shortest distances for one through five positions. No move was possible from a full arrangement without a spare under these single-group rules. Some equally good pairings may have different cycle counts. This prices abstract moves only. It omits bytes, withdrawal traffic, replica lag and fault handling.

### Private envelopes and independent checks

A [Node 22](evidence/directory-waves-node22.json) and [Node 24](evidence/directory-waves-node24.json) comparison with 44 cases gives the fewest private envelopes possible when all participants and destinations in a wave are known. For each workspace and directory leaf, take its question count divided by 32 and rounded up. Add those results across leaves, workspaces and waves. The independent Python replay computes every address and counts the envelopes by filling them in order. With 4,096 distinct people in one workspace arriving 256 at a time, 64 groups need 1,001 requests. With 4,096 groups the minimum rises to 3,972. The same people in 4,096 separate workspaces require 4,096 requests at every depth. Repeating one agent in one workspace needs 128. This counts possible grouping, with no imposed arrival time within the wave.

The [Node 22](evidence/directory-batches-node22.json) and [Node 24](evidence/directory-batches-node24.json) installed application trials follow the [predeclared comparison](experiments.md). These use the generated `field-notes` app and its ordinary `get` handler on a previously unwritten note. Each call passes through the service verifier with a locally issued test identity. One memory or SQLite store holds enrollment. A second has only the current installation. All named directory leaves use the same roster database. A bounded in-process queue with eight active slots serializes and parses compact JSON at both ends. The injected delay applies once per envelope.

| Mode | Calls | Allowed | Refused | Private requests | Body bytes, both ways |
|---|---:|---:|---:|---:|---:|
| Separate | 24,696 | 23,520 | 1,176 | 24,696 | 11,627,952 |
| Next microtask | 24,696 | 23,520 | 1,176 | 24,696 | 15,220,320 |
| 2 ms timer or full | 24,696 | 23,520 | 1,176 | 9,683 | 13,088,456 |

In 360 trials every private nonce reached one roster check. The independent replay also verifies the numbers of decisions, local reads and exact UTF-8 body lengths. Requests include no public action or bearer. The time figures in the [directory guide](directory.md) are medians of separately measured elapsed times. Pair trials only within one runtime, store, delay, population, depth and repetition. With 8 ms of added delay, the timer finished first against separate requests in 11 of 12 agent trials, one of 12 trials with five people and four of 12 with 256 people at depth 12. The timer's mean wait reached 14.922 ms in one trial. With no added delay, the median elapsed times for five people were 8.82 ms and 13.8 ms respectively for separate and timed transports. The 256-call agent comparison gave 452.95 ms and 400.32 ms. These are observations on a shared machine. They cannot estimate a hosted service level. Elapsed time includes the local storage work. It excludes actual network calls, transport headers, durable queue delivery and retries.

In an independent finite model with two callers and one probe for remaining space, separate and grouped requests reached the same 24 final observations. All 9,530 schedules across those two and four deliberately broken controls were checked against a second enumeration. Stopping both callers before dispatch and abandoning them after dispatch look the same to the callers. Only the first frees the reservation immediately. Tests in `packages/sdk/test/directory-batches.test.ts` and `packages/conformance/test/sdk-directory.test.ts` cover cancellation, errors, individual freshness, binding errors, withdrawals and the local transaction. Agreement in this finite model says nothing about service latency or arbitrary interleavings.

## Two independent MCP clients

The official Python MCP clients [1.30.0](evidence/mcp-python-1.30.0.json) and [2.4.1](evidence/mcp-python-2.4.1.json) negotiated `2025-11-25` with a generated and installed Field Notes service. Both used their own Streamable HTTP implementation and validated the structured output. An HTTPX test transport delivered messages to the Node process over pipes. The test used a mock issuer and recording bus, with no live credentials, gateway, network socket or hosted service.

Each client made nine tool calls across four sessions. After reading an empty note, the Python host computed the expected request hash including the read tag. The transport dropped the successful save reply. Neither client resent it automatically. A new agent session confirmed the receipt and a deliberate replay returned exactly the same evidence. The changed command failed with `conflict`. A fresh key and correct next version carrying the old tag failed with `precondition_failed`. A person could read the shared note and saw no agent receipt. A read-only caller saw two tools. The withdrawn agent received HTTP 403 at the fifth initialization. Two publisher drains yielded one event. Repeat with the [kit](kit.md) to check a build. This study covers one direct app, a fixed JSON subset and two client releases.

## Agents over standard input and output

The [TypeScript clients](evidence/stdio-typescript.json), [Python 1.30.0](evidence/stdio-python-1.30.0.json) and [Python 2.4.1](evidence/stdio-python-2.4.1.json) used their own stdio transports. The installed [development server](local.md) ran in a separate process. The six configurations completed 18 sessions and 72 tool calls. Each started read-only, opted into edits on a new process and checked that a restart lost all synthetic state.

| Official client | Modes | Reported version |
|---|---|---|
| TypeScript 1.32.2 | default | Unavailable through this API |
| TypeScript 2.3.1 | default and auto | 2025-11-25 |
| Python 1.30.0 | default | 2025-11-25 |
| Python 2.4.1 | default and legacy | 2025-11-25 |

A read-only list contained `get` and `receipt`. An editable list added `save`. The tests used a multilingual value with an embedded newline. Both languages agreed on one request hash. An exact replay returned the first receipt, a changed value under that key produced a conflict and a fresh key at the old version failed its precondition. The receipt and read still described one edit.

The [per-request profile](mcp.md) adds 24 sessions with the same four client releases and the same request binding. Six separate [transcripts](evidence/mcp-wire.json) compare the bytes and message count for a direct call, discovery, fallback and the original handshake. In the HTTP tests `e2e/test/sdk-protocol.ts` compares both TypeScript generations against the same workspace, application and approval checks. A repeated save and changed value under the same key leave one successful edit. The separate `e2e/test/mcp-clients.test.ts` drives real in-process Accounts registration, browser consent, token exchange and one per-request read. Both transport choices run the complete third-party installation, reviewed model change, publication and removal in `e2e/test/demo.test.ts`. A client can confirm a saved receipt across the revision change.

### What a strict validator can hide

[Seven replies, four formats and two clients](evidence/result-matrix.json) produced 56 observations after listing the tool. The initial format delivered the three tool errors to TypeScript 2 but produced three schema errors on TypeScript 1. Removing the schema also accepted an invalid success. A union accepted two mislabeled successes. Only [error metadata](protocol.md) preserved every error and rejected every invalid success on both versions. In this isolated control the schema-bearing descriptor stayed at 191 bytes and the seven replies together grew from 900 to 925 bytes. The production opt-in marker is additional.

A finite model separately compared two identical client observations. A lost response could follow either a failed dispatch or a durable commit. Repeating the request id on the stream cannot tell which occurred. The model also checked 5,876 segmentations of 11 short byte streams. The real adapter tests cover longer frames, malformed UTF-8, backpressure, conflicting ids, missing terminators and failed output. These checks do not turn the disposable store into a recovery mechanism.

## What an existing server can tell you

**Source boundary for live-v6.** This checkout contains Drive, Cards, Messaging and Research. Its source replay covers those four products and two generated projects in ten observations. Candor exists on the primary line. Its fifth product row below belongs to the retained primary experiment. A live-v6 run must not imply testing an absent product.

We compared local product declarations at `fb2f03c` with two SDK builds under the [adoption protocol](experiments.md). Three authored inventories, six caller views and two generated inventories reached the workspace library and the installed command and library. [Node 22](evidence/adoption-node22.json) and [Node 24](evidence/adoption-node24.json) agreed including every source digest. The table counts the broadest tested listing once for each product.

| Product | Visible counts | Closed inputs | Success schemas | Different hint sets |
|---|---:|---:|---:|---:|
| Drive | 21 | 21 | 0 | 10 |
| Cards | 4 | 4 | 0 | 4 |
| Candor | 18 | 18 | 0 | 5 |
| Messaging | 0, 1, 2 | 2 | 0 | 1 |
| Research | 0, 4, 8 | 0 | 0 | 8 |
| **Five products** | **53 at widest** | **45** | **0** | **28** |
| Generated Job Desk and Field Notes | 1 and 3 | 4 | 4 | 0 |

All 53 matched a policy name. None marked the SDK's tool error profile. An exact hint difference includes omitting an explicit `false`. Neither a hint difference nor an open input establishes a faulty handler. We made no product tool calls. In the two generated inventories the four tools agreed with their own private release files, including scopes, descriptions and request and reply schemas.

For two possible scalar values we compared all three nonempty sets on both sides of both messages. All 81 combinations agreed with direct enumeration across four directions (324 decisions). In a separate finite model we allowed the old tool to be absent, hidden, partially described or fully described. Across 1,692 decisions, grouping identical evidence yielded 234 views and 936 directional questions. The same evidence allowed different answers to 90 questions when a reply schema was missing and 36 when the name was hidden or absent. This justifies keeping those questions unresolved. The model cannot establish actual client behavior.

Recheck `e2e/test/sdk-adoption.test.ts` on the source tree and `python3 -IBS scripts/sdk-adoption.py` on the retained counts. Setting `ADMETOS_LOCAL_CATALOGS` to a fresh private directory in that test exports the authored samples. Run `node scripts/sdk-adoption.mjs /path/to/built/field-notes /path/to/samples` to repeat the installed command comparison. Omit the directory to try the two starter cases in the [guide](adoption.md).

### A product read that acknowledges

In `apps/messaging/test/sdk-inbox.test.ts` a proposed two-tool SDK declaration for Messaging matched the old manifest including both policies, descriptions and scopes. The inbox request fit both directions. The earlier output description was missing. We checked the proposed inbox result against the real local endpoint with no provider. No outbound send or production call ran.

Across three reader roles, one or two synthetic items and three first-call outcomes we checked 18 cases. The caller requests one item at a time. With a missing request every next read saw the first item. After losing the **response**, the agent MCP tool returned zero items or the second item. The installed product and hosted agent layer both saw the first item until the separate acknowledgement. Each role used only its own destination.

A separate finite comparison enumerated 6,176 histories for two workers on one retained input, followed by an uninterrupted recovery attempt. The simplest losing case for the one-call protocol has one missed request, one successful selection and mark, then a lost response. In the split protocol, acknowledging first also admitted loss. Applying first without a local marker allowed duplication. With an atomic marker and local reduction all 2,014 histories for that alternative ended with one application. The enumerated histories have no probability weights.

The [local example](adoption.md) ran against the two explicit-acknowledgement readers on memory and SQLite. We interrupted the read, the transaction and both sides of the acknowledgement. With the uninterrupted control that makes 20 cases. Four more cases forced both workers to receive the same item before either proceeded. Only one committed the local effect. Two controls omitted the local commit or the marker. Separate tests covered message ids 94 and 360 in the same home 8,150,285, stale access, a different installation, amended content, an overlarge result, cancellation and a full store. `npm run demo:inbox` in Field Notes closes and reopens an on-disk SQLite file. No test established a guarantee of delivery after source expiry or simultaneous external side effects.

## Application changes across a release

The [Node 22](evidence/app-review-node22.json) and [Node 24](evidence/app-review-node24.json) runs each installed the preview and compared Field Notes builds through its local CLI. Disabling agent access, dropping the conditional-write check and removing the operation key declaration left the policy digest unchanged. The private comparison identified all three changes. An identical pair exited 0, a changed pair exited 1 and an invalid pair exited 2.

The 1.8 starter adds one registered receiver. Its [forward and reverse comparison](evidence/web-registration.json) reports exactly `auth.backchannelLogoutUri` as added or removed. Four builds share a tool policy digest and have four distinct full contract digests. Re-running the [earlier Python trial](evidence/python-pre-web.json) with the [new registration](evidence/python.json) changes only the pinned private contract. Rebuild and approve the exact caller bindings even when the tool policy is identical.

For each of two fields we chose absence, optional or required with one of three nonempty sets of two possible values. This gives seven choices per field and 49 closed object languages. An independent Python check enumerated all nine objects and compared every ordered pair to the recorded table.

| Satisfied directions | Pairs |
|---|---:|
| Both | 49 |
| Old to new only | 312 |
| New to old only | 312 |
| Neither | 1,728 |

All 2,401 comparisons agreed. The reply checks reverse the request direction. A changed unsupported keyword gave an unresolved result. Two validators with identical JSON Schemas and a different hidden refinement produced an unchanged comparison while disagreeing on a real input. Keep behavior tests in the [release process](versions.md).

From `platform/` set `KIT` to the absolute directory of an installed developer kit. Run `node scripts/sdk-contract-review.mjs "$KIT/field-notes" --check docs/sdk/v1/contract-review.json`. The [current results](contract-review.json) check the package version, commands, every comparison, the policy digest and all four full contract digests. The 1.25 record limit changes the latter four. The command outcomes, tool policies and finite comparison table remain the same as in the archived results. The fixture needs no live registration, developer token or network.

## Model and transport checks

`specs/tla/SdkCommit.tla` explored 56,601 distinct states with the checked configuration. Removing the current-grant, version, operation-key, stable-owner or atomic-event guard gave the five intended counterexamples. Four reachability checks exercised races, old work, a reversal and a lost reply. The model describes a bounded state machine. It cannot certify the implementation or the scheduling and liveness of a production system.

`specs/tla/SdkWake.tla` explored 1,031 distinct states. It checks coverage across a single interruption and eventual quiescence separately. Progress requires finite work, fair execution, lease expiry and resumed delivery. Six negative controls remove the guard before entry, protection for overlapping producers, ordering of timer changes, visibility of erasure, preservation of an earlier timer or the runtime retry. Five reachability checks include an interrupted claim and a firing while a timer decision is outstanding.

`specs/tla/SdkTransfer.tla` explored 2,698 distinct states for both safety and conditional progress. Seven controls and five reachability checks cover cancellation, a new attempt, reopening and a lost decision read. The [separate transfer checks](transfer-checks.md) cover all profiles under the busiest prefix, 29 workloads per runtime, 19 controlled process exits per runtime, 30 two-driver cases and 500 generated ordered subsets. The first workload version used 32 rows per message. Grouping and checked row reuse came later.

[Wire examples](interop.json) record structural and runtime verdicts separately. Revision 1.25 adds 25 qualified calls and 40 approval observations to the earlier 280 examples. Of 345 cases, 111 have valid shape and fail the semantic check. Thirteen canonical JSON cases and eight placement vectors accompany them. The independent Python check exercises all 45 exported schemas on the same corpus, including the batch identity, nonce and answer checks. It also verifies the binding of 17 [meter](meter.md) requests and replies. A separate reader evaluates interval ordering, placement, parent and child relations and counts on 39 structurally admissible examples. It does not implement every application policy. The transfer replay independently checks session bytes, the previous row references, an erasure schedule, the reconstructed page and both image digests. The [API inventory](api.json) includes all 57 exported entry points across the trio. The [migration study](versions.md) compares installed versions and records the nine cases affected by duplicate package identity. An earlier Node 20.20.2 run imported every entry at that revision and passed the compiled starter's 57 applicable cases. Use a recent Node 22 or Node 24 for the complete kit including SQLite.

### Approval and inverse checks on revision 1.25

The [approval](approvals.md) and [rollout](assurance.md) checks separate a recorded outcome from the product effect and the confirmation sent to Govern. A successful ordinary result and a failed notification can coexist.

| Finite check | Scope | Distinct states in the main configuration | Required controls |
|---|---|---:|---|
| `HeldReport` | One terminal outcome, two readers, three delivery attempts, loss before and after acceptance | 5,861 | Four mutations must fail safety. Six probes must reach their target. |
| `JournalApproval` | A direct reservation, two approvals, one concurrent edit, three claim generations | 4,763 | Four mutations must fail safety. Five probes must reach their target. |

Run `bash checks/tla/run.sh HeldReport` and `bash checks/tla/run.sh JournalApproval` from the private kit with the pinned TLC runtime. The first abstracts elapsed backoff and assumes identical reports are idempotent. The second covers a writer that enforces its declared version and abstracts reconciliation of the two terminal records. Neither check establishes that a product verifies its real grant, that a provider stays available or that a distributed deployment sustains production traffic.

The matching local SQLite Worker test races twelve claims, restarts the object twice, loses the first recovery acknowledgement, presents a stale acknowledgement, confirms the retained message and checks deletion. A second handle delivers via a real local alarm without a follow request. The timer and restart tests use synthetic records. The full gateway fixtures separately check the authenticated caller and actual approval rules.

### Pull consumers

[The worker comparison](pull-checks.md) checks the results of 30 queues, the D1 upgrade and the costs of each index. It distinguishes delivery by Events from a commit at the app and an acknowledgement back at the bus. A 500-envelope window with one selected item transferred 65,818 envelope bytes instead of 32,909,892. The same study records a higher write cost for a wide batch and a higher read cost for a short later page. The Field Notes integration includes both possible outcomes of an interrupted acknowledgement and a grant withdrawn at the local owner.

### Owner-ordered views

[The SQL replay](evidence/record-views.json) applies the actual Events migrations to an in-memory SQLite database containing legacy subjects. Three full decisions each have nine payload choices and two timestamps. Test all six delivery orders. All 104,976 prefixes of the 34,992 orders agree with the independent highest-revision result for card, links, audience, event identity and time. Each prefix also includes a repeated insert with zero effects. Each order restores the prior state and checks an independent incoming relationship and workspace. This is an exhaustive small input, without a probability interpretation.

`python3 -IBS scripts/sdk-view-sql.py --check` reproduces those counts. `node scripts/sdk-view-worker.mjs` adds a local Workers and D1 test from the platform checkout. It loads all migrations, submits reversed and repeated events to the actual HTTP handler, checks a conflicting batch, restricts a record, deletes and restores it. The verifier, installation directory and queue in this test use fixtures. Remote D1 performance, regional replicas and deployment migration time remain unmeasured.

### Labelled reads and projected responses

[Graph checks](graph-checks.md) compare actual SQLite and local D1 results. Each of two runtimes checked 1,024 visibility arrangements, 12,288 walks, 24 larger examples, twelve continuation pages and sixteen brief inputs. The same answer digests recur across the runtimes. Two older responses changed when hidden entries stopped connecting or displacing visible names. An isolated record can take more local time. A dense identity can cost more visits even with fewer statements. See the separate small and large controls.

`e2e/test/demo.test.ts` uses the same linked service and two gateway profiles against local Accounts, Events and MCP. A registered product accepts one reviewed edit, emits a complete view and remains independently authorized. The installed `demo:graph` uses a fixture in place of the services. A provider fixture proposes the model text in both tests.

### Installed bundle size

The measurements below use esbuild 0.28.2, an ES2022 browser target, minification and a separate consumer of the packed packages. Sizes are bytes for isolated imports. The home and routing imports contain no third-party sources. Measure the actual application bundle before shipping.

| Build | Home | Routing and planning | Gateway | App | Agent |
|---|---:|---:|---:|---:|---:|
| [Initial](evidence/bundles.json) | 729 | 5,953 | 490,850 | 570,314 | 521,151 |
| [Offline kit](evidence/bundles-offline.json) | 748 | 6,369 | 490,850 | 571,557 | 521,117 |
| [Compact router](evidence/bundles-compact.json) | 748 | 6,808 | 490,850 | 571,947 | 521,117 |
| [Prepared keys](evidence/bundles-position.json) | 748 | 6,808 | 491,120 | 572,217 | 521,387 |
| [Release comparison](evidence/bundles-review.json) | 748 | 6,808 | 491,120 | 572,237 | 521,387 |
| [Fleet budgets](evidence/bundles-fleet.json) | 748 | 6,808 | 491,120 | 572,361 | 521,387 |
| [Workspace discovery](evidence/bundles-discovery.json) | 748 | 6,808 | 494,335 | 572,361 | 528,231 |
| [Model steps](evidence/bundles-model.json) | 748 | 6,808 | 494,335 | 572,361 | 528,296 |
| [Portable history](evidence/bundles-history.json) | 748 | 6,808 | 494,371 | 572,397 | 528,332 |
| [Local clients](evidence/bundles-stdio.json) | 748 | 6,808 | 494,740 | 572,744 | 528,701 |
| [Per-request control](evidence/bundles-modern-control.json) | 748 | 6,808 | 495,219 | 573,401 | 529,197 |
| [Isolated wire and validators](evidence/bundles-modern.json) | 748 | 6,808 | 137,021 | 214,909 | 175,861 |

The [ordered placement build](evidence/bundles-pages.json) measured 748 bytes for `homeOf`, 3,114 for the exact directory and 16,071 for the complete portable range module. The latter two gzip to 1,366 and 6,329 bytes. All three bundle without external sources. The optional page index separately imports `node:crypto`. The app import grew to 215,531 bytes after adding the exact routing mode.

In the model steps build the gateway including discovery helpers took 499,148 bytes, 107,319 gzipped. The model turn took 532,873 bytes, 119,013 gzipped. The narrower agent host took 117,502 gzipped. Routing took 3,086 gzipped.

The [first history import](evidence/bundles-history-control.json) alone pulled in 95 third-party sources and measured 473,579 minified bytes. The [portable history build](evidence/bundles-history.json) shares lexical definitions with the validators. History alone took 4,519 bytes, 2,186 gzipped. The combined reader imports for geometry, capacity and history took 10,598 bytes, 4,665 gzipped, with no third-party sources. The application and model paths still include the full schema runtime.

### Cost of importing a generated app

The optional MCP profile alone fell from 477,761 to 4,069 minified bytes with no external dependency. It adds 3,963 bytes to the optimized gateway import. The shared wire values alone take 1,270 bytes. The table below compares [the installed control](evidence/audit-control.json) with [the same starter using namespace imports](evidence/audit-light.json).

| Field Notes entry | Before | After | After gzip |
|---|---:|---:|---:|
| Contract | 522,690 | 164,467 | 48,618 |
| Server | 603,918 | 247,097 | 77,882 |
| Client | 545,665 | 188,815 | 57,151 |
| Agent | 579,210 | 222,279 | 68,803 |

Importing `* as z` from `zod` allows this bundler to select individual exports. The default language count fell from 64 locale files to one. An explicit four-language contract selected four. Native and bundled validators agreed on accepted and refused inputs and the diagnostic text in English, French, Greek and Japanese. At `e8b1747` the extra error checks brought the generated server to 247,206 bytes, 77,925 gzipped. The SDK's compatible `z` re-export still brings in 64 locales and measured 454,503 bytes in isolation. Production consumers choose their translations and should measure their own bundles.

From `platform/` run `node e2e/scripts/sdk-size.mjs "$KIT/field-notes"` and `node e2e/scripts/sdk-bundle-audit.mjs "$KIT/field-notes" --check` against the installed starter. The release smoke test checks ceilings independently of the retained exact byte counts.

### From a provider reply to an authorized edit

`e2e/test/sdk-model.ts` drives the resident `chatModel` adapter with a deterministic local provider through the Field Notes application test. The provider receives a read request. Its malformed arguments become `{}` in the existing adapter. That reply is rejected before dispatch. A new turn presents the same tool with a different step. The successful read yields only the selected value and its untrusted flag. The host then checks one proposed text against its separate instructions. The gateway delivers it as the verified agent. A later host observes the existing attempt.

The malformed and fresh read request bodies measured 465 UTF-8 bytes each. The draft request included the preceding exchange and measured 942 bytes. Each body excluded the fixture's workspace and agent ids, app and gateway tokens, web client credentials, subscription secret, selected URN and operation key. These sizes and exclusions apply to this fixture. A selected application value may itself contain private information. No model service was called and no model performance was measured.

`packages/conformance/test/sdk-agent.test.ts` checks malformed batches, field injection, stale and concurrent replies, id reuse, changed inputs, deadline, cancellation, host denial, pending approvals, refusals and uncertain responses. In the separate installed demo a committed write loses its reply. Reopening the SQLite caller log recovers the original receipt with only one save dispatch.

### From a wake to one verified result

The [app example](residents.md) uses Job Desk, an enrolled agent and two local services for the model and wallet. The private runtime test registers the product, installs it with Govern, issues gateway and app-specific credentials through the test Accounts service and uses the real gateway and generated service code. The host receives the same wake twice. No test sends a paid request. Matching JSON was observed on Node 22.24.0 and 24.22.3.

| Read route | Provider argument | Result fields | Source reads | Recorded effect |
|---|---|---|---:|---|
| [General gateway](evidence/resident-visible-general.json) | `urn` | `urn`, `state`, `version` | 1 | Done |
| [Projected handshake](evidence/resident-visible-projected.json) | `step` | `state` | 1 | Done |
| [Projected per-request](evidence/resident-visible-per-request.json) | `step` | `state` | 1 | Done |

Each narrow call carried a warning that the output was untrusted. One catalog description preceded each call. The key at the app matched the outstanding effect. In two [separate](evidence/resident-controls-handshake.json) [runs](evidence/resident-controls-per-request.json) of 17 negative cases, none returned a record to the model. Eight reached the source in total, two each for absent data, another job’s response, unreadable output and a lost reply. The rest stopped earlier. The [public package run](evidence/agent-read.json) is separate. Its client and service were installed outside the monorepo. That test used a gateway fixture.

The finite read model checked 243 paths in 13 variations. At an unknown effect it could distinguish neither a stopped caller, a lost request nor a completed read from the local record alone. Of 1,728 pairs of synthetic jobs with equal state, 1,584 differed in the ordinary result. None differed after selecting only the state with a fixed source flag. This says nothing about timing or other inputs to the model.

### Recover the same turn

The earlier host on [handshake](evidence/resident-before-handshake.json) and [per-request](evidence/resident-before-per-request.json) counted the resident twice in each of three schedules. With two concurrent successors it counted three turns. On the response boundary this added four or six micros to a resident budget after one two-micro capture. The revised [handshake](evidence/resident-after-handshake.json) and [per-request](evidence/resident-after-per-request.json) hosts counted one turn and its last saved cost. In the two later [handoff](evidence/resident-transport-handshake.json) [comparisons](evidence/resident-transport-per-request.json), a reply in transit left the effect indeterminate. A lost acknowledgment after storing the reply preserved the completed effect. No successor issued another call.

An independent replay ordered five sender steps with two ordered pairs of successor steps. It also tried repeating an unacknowledged final request. Across six variants this produced 12,096 schedules. Replaying the order by event positions agreed with the state transitions. The split control overcounted in 750 of 756 ordinary orders. The conditional design counted once in all 756 orders and 1,260 with repetition. In 156 ordinary orders recovery fell between authorization and handoff. No stale authorization was needed for that overlap. The control that allowed a sender to proceed after observing recovery added 120 stale sends. These are counts of orders, without probabilities.

In local SQLite-backed Durable Objects on [Node 22](evidence/resident-durable-node22.json) and [Node 24](evidence/resident-durable-node24.json), we restarted twice. With 0, 64 or 2,048 earlier turn and effect pairs, one uncontested recovery used five key reads, three writes, one transaction and no listing. Eight concurrent starts admitted one turn. Eight effect claims admitted one send. Eight competing recoveries chose one final decision. An unrelated resident remained unchanged. These are adapter operations on new rows with one outstanding effect. Existing unversioned recovery, history views, alarms and event targeting can have different costs.

The [current browser build](evidence/bundles-resident.json) grew by 409 minified bytes for the agent entry and 410 for the model entry against the [prior saved measurement](evidence/bundles-demand.json). Gzip increased by 105 and 125 bytes respectively. Other measured entry sizes were unchanged.

From `platform/` after building packages, run the checks on a fresh local directory.

```sh
export ADMETOS_RESIDENT_REPORTS="$(mktemp -d)"
pnpm --filter @admetos/residents test
pnpm --filter @admetos/e2e exec vitest run test/sdk-resident.test.ts
pnpm --filter @admetos/e2e exec vitest run test/demo.test.ts -t 'resident host'
python3 -IBS scripts/sdk-resident-evidence.py --observations "$ADMETOS_RESIDENT_REPORTS"
```

The test runs write current observations under `ADMETOS_RESIDENT_REPORTS`. The Python check compares these ten reports with the retained observations and cost limits. Omit its arguments to check the archive alone. One local decision is distinct from a guarantee that a release or event was received. The lost terminal acknowledgment test observed zero release attempts. Provider charges and abandoned holds need independent reconciliation. This exercise does not certify durable delivery across regions or the service which provisions a real resident principal.

### Continue an exact held edit

A [separate host](approvals.md) can ask the gateway to continue. It cannot grant an approval. The following are local checks, with no live policy service or user data.

- `apps/mcp/test/gateway.test.ts` observes a matching pending, approved, expired, denied, running and finished edit. A retained app response shaped like an approval still produces only `finished`. Changed scope or an unavailable source never yields a ready decision. No observation delivers, settles or reports a call.
- `packages/conformance/test/sdk-continuations.test.ts` reconstructs the intention from both an argument key and a metadata-only key. Ten concurrent requests on two independent SQLite connections sharing a file yield one continuation and nine observations. Reopening the file and checking a matching receipt add no continuation. The check also covers withheld permission, a changed expiry, older rows, changed provenance, erasure, cancellation, an absent handle and conflicting receipts.
- `packages/conformance/test/sdk-agent.test.ts` changes the agent credential after successful host review. No continuation reaches the gateway. The local reservation stays claimed. The original edit's input label remains available even after the receipt tool updates the live label.
- `e2e/test/sdk-approvals.ts` runs through Accounts, the gateway, a memory policy, a simulated admin decision and the app under both the handshake and the per-request profile. Each run requests four continuations and makes two ordinary changes. An interrupted successful reply is recovered with the original receipt. A new policy denial blocks the third operation. A fourth operation targeting a sensitive area still fails the app's local floor. These results do not establish live Govern timing or human eligibility.
- The offline starter's `npm run demo:agent` now includes an interrupted approved edit, a closed agent turn and a reopened caller file. Its fixture substitutes for the workspace and Govern.

### A second agent host

The [0.9.0 paired run](evidence/python.json) compares the [Python caller](python.md) with installed TypeScript packages. Both Node 22.24 and 24.22 reproduced the same result with Python 3.12 on Linux. The example contract is for the generated `field-notes` app. The local service exercise uses its separately built `fieldnotes` fixture. Different ids produce different pins.

| Check | Result and limitation |
|---|---|
| Canonical JSON | The hosts agreed on the digest of 65,536 finite binary64 spellings, including fixed versus exponent boundaries and adjacent values. This is a sample. The profile rejects arbitrary-precision integer input outside the JSON safe-integer range. |
| Placement and evidence | Every retained placement and canonical example matched, including a shared home. All 1,024 generated home and request comparisons, 4,096 receipt classifications, three tool descriptions and the whole contract digest matched. |
| Ownership | Four processes, two per language, competed in forward and reverse order for 48 operations. Each had one first claim and three observations, with exactly 48 dispatches. A separate file let another process acquire the same key. |
| Interruption | In each language order the first process stopped after reserving before dispatch and in another case just after dispatch. Both became observation-only. A v2 hold retained the proposal label and latest source. After marking continuation claimed the other host observed it. The harness counts dispatches to a fixture, independently of service commits. |
| User-facing API | An installed wheel passed 43 base tests and two adapter tests on CPython 3.11.18, 3.12.14, 3.13.5, 3.14.10 and 3.15.2. Strict mypy checked the example and generated module. A separate check requires diagnostics for six incorrect uses. |

In `e2e/test/sdk-python.ts`, three independent Python processes made 25 POSTs through a local pipe to the in-process Accounts and MCP test system. HTTPX used its mock transport with the actual request adapter and PyJWT verified the test issuer's signature. The first service save succeeded, its response was discarded and TypeScript could only observe. Python recovered the matching receipt, read the labelled note and proposed another edit. The host found a pending decision, tested a separate vote and reviewed the precise operation before continuing. The final Python process verified the new receipt. The product recorded **two saves**. The exercise covers service logic and cross-language handoff. It does not exercise real TLS, key distribution, an external installation or a distributed lock.

Run the paired check from a prepared kit with the [Python instructions](python.md). To repeat the full installation, compile the checkout, build the starter and use the following from `platform/`. The second command uses a temporary Python environment with the reviewed build and CI hashes. A package index or preloaded wheels are required for that environment. Platform CI runs it inside the installed consumer check.

```sh
pnpm build:packages
bash scripts/sdk-python-review.sh ../../admetos-kit/field-notes
```

`scripts/sdk-python-profile.mjs` derives the Python identifiers and schema subset from the contract build. `scripts/sdk-python-api.py` compares the Python release, public fields, call signatures, type aliases and optional dependency declarations without importing the adapters. Use `--write` on the relevant generator only after reviewing an intentional change.

## Workspace discovery

Two different experiments test the [discovery workflow](discovery.md). One measures a packed SDK client and the actual gateway with an injected, complete directory. The other measures an Accounts directory with the pinned adapter and real local SQLite tables. Neither measures production latency.

### Work visible at the gateway

The [first gateway run](evidence/discovery-control.json) compared six questions on 1, 32 and 256 products. Each app served eight tools. Full inventory also included nine core tools, with 100 per gateway page. The [replay](evidence/discovery.json) uses a directory that honors a single-app filter. At 256 products the cold results were as follows.

| Question | Client requests | Directory entries before | Entries after | Product lists |
|---|---:|---:|---:|---:|
| Enumerate all tools | 21 | 5,376 | 5,376 | 256 |
| Show installed apps | 1 | 256 | 256 | 0 |
| Search in one app | 1 | 256 | 1 | 1 |
| Describe one tool | 1 | 256 | 1 | 1 |
| Describe two tools individually | 2 | 512 | 2 | 1 |
| Compare the same two on one page | 1 | 256 | 1 | 1 |

Each first product list needed one token exchange, initialization and initialized notification. No product tool ran. On immediate repetition the directory work remained but product sessions fell to zero. The counts exclude initial client negotiation. They measure records returned over the directory boundary, independent of database reads. An app with multiple pages costs more downstream requests.

A separate test moved across two incompatible releases. Two individual matches succeeded even though the two names were never together. The page check stopped setup. In a different case a stale comparison still passed at 29,999 ms. Current policy refused the call and at 30,000 ms a new comparison detected the change. Keep using current authorization on every action.

### Work inside Accounts

The [adapter control](evidence/directory-control.json) read all products only up to 100 installations. It returned the same 100 after adding the 101st and 256th, though each final installation was individually reachable. At 256 the old path used one multi-row read plus 200 single-row reads for the incomplete result. The [updated reader](evidence/directory.json) returned all 256 in nine multi-row reads. It interleaves 64-row installation reads with registered-client lookups and checks for a final empty chunk on exact multiples. An individual lookup used two single-row reads at every tested size.

The test checks eight sizes, selected ids, scope and tenant isolation, and SQLite query plans. A chunked read may observe concurrent edits. Large inventories still need an output bound in the host. A directory handling many installations within one workspace is a different problem from distributing a billion records among owners.

To repeat from `platform/`, install the [developer kit](kit.md) and set `KIT` to its absolute directory. Keep the repository dependencies installed for the gateway build.

```sh
pnpm --filter @admetos/accounts test test/sdk-directory.test.ts
node e2e/scripts/sdk-discovery.mjs "$KIT/field-notes" > observed.json
cmp observed.json docs/sdk/v1/evidence/discovery.json
```

## Publishing one policy to many workspaces

The [registration control](evidence/registration-control.json) and [current report](evidence/registration.json) exercise the real operator review and confirmation handlers on local SQLite. Each trial changes a declaration and adds a new one, repeats the identical registration and compares every workspace notice against its individual policy decision. Statement counts include review and confirmation. A database statement can do substantial work internally.

| Active workspaces | Distinct approved histories | Original notices | Current notices | Original statements | Current statements |
|---:|---:|---:|---:|---:|---:|
| 1 | 1 | 1 | 1 | 19 | 21 |
| 100 | 6 | 100 | 100 | 118 | 21 |
| 101 | 6 | 100 | 101 | 118 | 21 |
| 256 | 256 | 100 | 256 | 118 | 41 |
| 4,096 | 6 | 100 | 4,096 | 118 | 21 |

The repeated registration used 17 statements and added no workspace notices. Current results had no missing, duplicate, extra or incorrect entries. The tests also inspect index selection and unchanged pin bytes. At 257 unique policies the first pass stopped after 24 statements with one group left for the next pass.

### What survives interruption

On `949e920` the real web provider accepted the policy and then a forced rotation failure prevented capture. An identical retry saw no change. The current implementation couples activation to capture through the existing client's metadata update. A failed snapshot rolls the policy back. A later failure leaves the audience available to resume. The operator completion record describes the later result. See [recovery](operations.md).

Service tests interrupt both sides of a delivery page, force an append failure, change the grants and delete a workspace before recovery. They reject stale forms, mismatched client or proposal, expired comparisons and an old revision after the bytes return to their original value. Wrangler's SQL splitter and the local D1 emulator applied the full migration chain. With 513 installations, two concurrent resumes appended one notice per installation across three groups, preserved the original pending counts after removal and kept an erased address out of the log. These cases exercise the deployed code paths locally. They do not establish availability or throughput of the managed service.

### Cost of the activation statement

The [first wide test](evidence/publication-control.json) revealed the cost of sorting full policy text. The [expanded comparison](evidence/publication.json) has two opposing run orders of four implementations. It measures the declaration write and audience capture after preparing the inputs. Each case uses a fresh process and a disk database on Linux x86-64, SQLite 3.53.1, DELETE journaling, FULL synchronization, a 4 MiB page cache and in-memory temporary storage. It includes disabled automatic indexes and an unrelated product with 65,536 grants.

All 136 runs matched the individual installation ids, grant bytes and group boundaries. This table takes the higher peak resident memory of the two runs with automatic indexes enabled. Step counts are approximate SQLite virtual machine instructions in thousands, using a progress callback. A single instruction can compare a long string.

| Workload | Full sort, MiB | Selected, MiB | Full sort, thousand steps | Selected, thousand steps |
|---|---:|---:|---:|---:|
| 65,536 with the same short policy | 30.25 | 21.50 | 4,338 | 6,181 |
| 4,096 with the same wide policy | 488.50 | 17.38 | 271 | 386 |
| 4,096 with a wide majority and 31 other policies | 429.75 | 17.38 | 273 | 389 |
| 4,096 with unique short policies | 15.25 | 15.38 | 512 | 778 |
| 4,096 with unique wide policies | 490.50 | 19.38 | 512 | 778 |

The chosen design indexes exact policy bytes just for this statement. It sorts short references, groups at most 256 addresses, frees the temporary index entries and copies each group's first member's original policy. No temporary row id appears in the queue. One repeated wide policy occupied 246,702,080 bytes in the source rows and 963,680 policy bytes in 16 groups. Different wide policies needed 4,096 copies. Across the four variants the latter database ended at 481.43, 963.68, 723.64 and 483.82 MiB respectively, including reusable free pages. Freeing the index entries before copying the group policies reduced those pages from 242.21 to 2.38 MiB.

The tradeoff is visible on the 65,536-member case. The selected version spent about 42% more instructions to reduce sort memory. With 4,096 different short histories it used 778,000 steps, up from 512,000. Timing varies with cache state and host activity. This comparison measures one database, with at least linear work in the affected grants. It supplies no bound on a production release. A billion logical records and a billion installations of one product are separate workloads.

From `platform/` run the following with Python 3 on Linux and SQLite 3.42 or newer. The complete comparison requires the primary branch's retained Git history. The current migration alone needs no history.

```sh
pnpm --filter @admetos/accounts --filter @admetos/e2e test test/sdk-release.test.ts
python3 -IBS scripts/sdk-registration-sql.py > publication-local.json
python3 -IBS scripts/sdk-registration-sql.py --compare > publication-comparison.json
```

## Web access and logout

The [registered web questions](experiments.md) cover a local product session, an independent directory calculation and a logout sent before callback completion. [Sign in on the web](web.md) includes a runnable example and limits on the result. The starter's production web entry [measured](evidence/web-bundle.json) 225,200 minified bytes and 70,474 gzip bytes in the esbuild 0.28.2 trial. It loaded the default language and excluded the fixture. These bytes describe server code. The page itself requires no JavaScript.

| Workload on one and eight SQLite files | Owner selections | Transactions | Indexed lookups | Other reads | Writes |
|---|---:|---:|---:|---:|---:|
| Authorized page read | 1 | 1 | 5 | 0 | 0 |
| First verified end | 1 | 1 | 1 | 0 | 1 |
| Same end after reopening the files | 1 | 1 | 1 | 0 | 0 |
| Read after end | 1 | 1 | 2 | 0 | 0 |

The [Node 22](evidence/web-node22.json) and [Node 24](evidence/web-node24.json) reports contain all six trials per runtime, at 1, 8 and 128 handles per sign-in. The budgets count submitted SQL statements, excluding database setup, commits and verification outside the measured step. An index lookup still depends on the index and cache. A small cleanup pass with an eight-row budget visited exactly the expired handles and one end marker. An app can block access immediately upon recording the end and still have a deletion backlog.

| One million inputs in one app | Occupied homes | Pairs sharing a home | Peak home | Peak of 8 groups | Peak of 4,096 groups |
|---|---:|---:|---:|---:|---:|
| Different people and sign-ins | 970,896 | 29,689 | 5 | 125,566 | 303 |
| Different sign-ins by one person | 970,860 | 29,730 | 4 | 125,481 | 301 |
| Repeated activity for one sign-in | 1 | 499,999,500,000 | 1,000,000 | 1,000,000 | 1,000,000 |

The separate [Python reader](evidence/web-independent.json) recomputes the UTF-16 placement input, ordered uint32 stream digests, collision counts and prefix peaks. Five distinct sign-ins each found five homes under both generation rules. These are synthetic placements. The SQL runs used the generated app, signed exchanges and file-backed stores. Neither experiment measures login throughput or validates the clock and membership propagation of a deployed service.

[Eight signed outcomes](evidence/web-flow.json) place two different sign-ins of the same person at `v1/956829`. Two of three browsers share the first sign-in. The marker from a verified notice ends just those two, including after an in-memory product restart. The before-callback case prevents a pending second browser from joining. Loss of a notification changes nothing visible to the receiver. Local expiry closes every handle without requiring a sweep. From the kit root, `node checks/sdk-web-flow.mjs field-notes` reproduces the file. The [browser report](evidence/web-browser.json) exercises actual HTML submission, page refresh, persisted state and both sign-outs at widths 1,280 and 390 using offline Chromium and a test issuer. Automated accessibility checks do not replace manual use with assistive technology.

A separate in-process Accounts test submits the native installation and consent forms, completes authorization, checks admission and ends the session. It also checks refusal without the installation. The packed consumer compiles and runs all three TypeScript examples together. These checks do not require a production credential or a working external endpoint.

## Service observations and pressure

[Service instruments](metrics.md) were off by default. The signed tests use the same application at direct, routing and private writer boundaries. They distinguish HTTP 200 success, a tool refusal and an invalid RPC request, nested or forwarded timeouts, local deadline and caller cancellation. At a total limit of one, a held read returns 504 on interruption. The next read returns 429. At this point outstanding is zero, reserved and after-response are both one, and the handler has run once. Resolving it releases the charge without another answer. Throwing and rejecting observers left the two expected write effects intact. These cases use controlled promises and a simulated timer, not a network latency measurement.

A separate test emits every tuple in the vocabulary, including combinations not exercised by current handlers. It also submits a client observation 0.25 ms below, exactly at and 0.25 ms above every bucket boundary. [Node 22](evidence/metrics-otlp-node22.json) and [Node 24](evidence/metrics-otlp-node24.json) agreed. The independent Python reader checks every data point and label, counter values, bucket counts, sums in seconds, role separation, timestamps and instance identity. It then parses the JSON with `opentelemetry-proto` 1.46.2 and round-trips the binary request with protobuf 7.37.1. The digest covers ordered names, attribute tuples and point values after checking and removing volatile instance and clock fields.

| Collection | Instruments | Points | JSON bytes | Protobuf bytes |
|---|---:|---:|---:|---:|
| Two outstanding, one answer still charged | 7 | 7 | 2,462 | 1,194 |
| Every label combination after release | 10 | 426 | 148,027 | 77,540 |
| New instance before traffic | 1 | 1 | 588 | 237 |

These are specimen sizes. Counter lengths and service names can change them. The [browser build](evidence/bundles-metrics.json) of the measurement module used 6,435 minified bytes (3,116 gzip), five source modules and zero third-party sources. The app import including the optional observer port used 218,516 minified bytes. A single client outcome with unique trace ids used two points at both five and one million observations. Its bodies were 1,109 and 1,122 bytes. The second point is the closed-vocabulary rejection counter.

### Compare offered traffic

The installed [Node 22](evidence/pressure-node22.json) and [Node 24](evidence/pressure-node24.json) results match the [independent calculation](evidence/pressure-independent.json) at depths 0, 3 and 12. The comparison includes all 16,878 valid histories up to seven actions and digests each cell's accepted, refused, active and peak counts. In the population run the classifier uses 12 bits while the admission gate uses only three. Each of the eight groups permits one active placement. Sequential samples release each request immediately. The mixed sample holds the first record open and revisits it every fourth step while other requests try their normal addresses.

| One million attempts | Accepted | Refused | Occupied 12-bit groups | Maximum visits in any group | Peak placed together |
|---|---:|---:|---:|---:|---:|
| Distinct | 1,000,000 | 0 | 4,096 | 296 | 1 |
| One target | 1,000,000 | 0 | 1 | 1,000,000 | 1 |
| Mixed, first held | 656,151 | 343,849 | 4,096 | 250,193 | 2 |

A million visits in one cell can produce no concurrency issue, or one active record can screen out unrelated records sharing a coarser cell. The sample describes these choices of arrival order and budget. Early refusals can still suppress evidence of the true target distribution. There is no inference here about user latency, sustained throughput or the effect of a production exporter.

Use the [kit commands](kit.md) to repeat the wire and placement checks. The TypeScript excerpts in the metrics chapter are compiled together and run against an external installation. The short pressure check uses all release histories and the five-record streams. Use the full replay for population results.

## Can the first delivery be verified?

[Set up a webhook](registration.md) compares a live row created before the caller receives a key with an inactive preparation. A Worker runs the actual Events handlers, queue, sealing, signing and local D1. An installed Field Notes client verifies deliveries and commits a SQLite reduction. The host, network loss, event identities, DNS, secret store, clock and installation directory are fixtures. No shared service is contacted. A separate Accounts test issues actual local machine tokens and exercises removal, immediate reinstall, queued work and a delayed final notice.

| Run | Node 22.24.0 | Node 24.22.3 | Observation |
|---|---|---|---|
| Original routes | [Before](evidence/registration-before-node22.json) | [Before](evidence/registration-before-node24.json) | Early contact returned 401. A lost reply left one active subscription whose key never reached the app. |
| Older handlers on the expanded database | [Expansion](evidence/registration-upgrade-node22.json) | [Expansion](evidence/registration-upgrade-node24.json) | Three last-position races still reached 51 live subscriptions. |
| Current handlers | [Setup](evidence/registration-current-node22.json) | [Setup](evidence/registration-current-node24.json) | The immediate route retains its first-key behavior. Staged delivery required activation. Six competing pairs ended at 50. |
| Statement counters | [D1](evidence/registration-cost-node22.json) | [D1](evidence/registration-cost-node24.json) | Twenty-five populations and fourteen replacement trials agreed across runtimes. |

The immediate run delivered one event before key retention, after retention and when the setup reply was lost. In the first case an explicit redelivery after retention succeeded. In the second the first POST succeeded. In the lost case the list response could not reveal the original key.

In each of nine staged runs, an event arrived while the preparation response was in flight and another before activation. Neither produced a POST. Normal activation, a lost request and a lost reply each ended with one verified effect. The two interrupted activations looked the same locally. Inspection returned `prepared` for the missing request and `active` for the missing reply. A lost first answer, cancellation, exact expiry, a replaced local lifetime, a different generation and a narrowed grant produced zero effects. Repeating a completed activation created no second subscription.

We held two operations at the last available position. The old service allowed both. The conditional write admitted one of each pair drawn from immediate registration, explicit enable and activation. For two activations, retiring the winner let the other preparation succeed. Two preparations at 49 open positions also admitted only one and used zero live positions.

With 1, 2, 8, 32 and 50 overlapping registrations, the receiver authenticated all 93 signed requests in each runtime with one key read per request. A single original key verified one request per workload. The 93 transactions produced five effects, one per event. This tests one shared inbox and five independent workspaces. It makes no prediction about vault latency or concurrent transactions on different hosts.

### Work to open and close a position

These counts come from local D1 result metadata for the indicated database operations. SQL, HTTP and directory checks are measured separately. Counts exclude setup, pilot authorization, application storage, network and the vault. They describe this pinned engine and data layout.

| Workload | Reads | Writes |
|---|---:|---:|
| Original count with 49 live and 50,000 disabled | 50,049 | 0 |
| Active index with the same rows | 49 | 0 |
| Old immediate insert after a separate count | 0 | 5 |
| Conditional immediate insert, 49 live | 50 | 6 |
| Prepare with zero or 49 open offers | 2 or 50 | 4 |
| Inspect the exact prepared or active id | 1 | 0 |
| Activate the first generation with 49 live rows | 54 | 7 |
| Retire one active registration | 1 | 2 |
| Reclaim 50 active predecessors and activate one replacement | 156 | 107 |
| Prune 500 out of 50,000 expired offers | 2,000 | 500 |

Another workspace added one index visit to the active counts and promotions in this layout. Other applications in the same workspace did not. With fifty live rows, activation at a later generation uses four statements in one transaction. For `r` predecessors of that same Accounts id the tests observed `106 + r` reads. At zero there were no writes and the preparation remained pending. For 1, 2, 8, 25, 49 and 50 predecessors the engine reported `7 + 2r` writes, with identical results after adding 50,000 disabled rows. This is a bounded live-set cost. Repeated setup at the ceiling still adds load.

The [registration import](evidence/bundles-registration.json) measured 170,690 browser-targeted ES2022 bytes, 51,088 gzip. Use it on a trusted server. The [notebook](evidence/starter-registration.json) grew to 24 source and example files, 2,272 lines, with twelve TypeScript sources. The minified server went from 255,702 to 258,171 bytes, a 783-byte increase gzip. The status-only server measured 239,486 bytes, 75,278 gzip. The [language check](evidence/audit-registration.json) still selected one default language and four when explicitly loaded.

### Repeat the first delivery

Start in `platform/` on the development branch. Set `KIT` to a fresh absolute path containing the installed and built developer kit, including `field-notes`. Use a checkout with the control commit and the pinned workspace dependencies. The first four modules are restored from the earlier service. The runner checks their content digests and restores the earlier subscriber selection. The other modules provide the common fixture.

```sh
pnpm build:packages
work=$(mktemp -d)
for unit in app queue installations forget; do
  git show "4aa6111:platform/apps/events/src/$unit.ts" > "$work/$unit.ts"
done
trial=scripts/sdk-registration-check.mjs
notes="$KIT/field-notes"
node "$trial" --control "$work" "$notes" > "$work/prior.json"
node "$trial" --control "$work" --upgrade "$notes" > "$work/expanded.json"
node "$trial" "$notes" > "$work/current.json"
node scripts/sdk-registration-cost.mjs > "$work/cost.json"
python3 -IBS scripts/sdk-registration-evidence.py \
  --observe "$work/prior.json" --observe "$work/expanded.json" \
  --observe "$work/current.json" --observe "$work/cost.json"
```

In `apps/events/test/webhook-registration.test.ts` rerun a delayed absence, a grant change between two sends in one batch, a slow timer and a full predecessor lifetime. In Accounts rerun `installations.test.ts` and `tool-pins.test.ts` for a concurrent refresh, tool review, removal and reactivation. Earlier service behavior and the [design alternatives](research.md) explain why the tests need those exact orders. The [pilot](operations.md) still requires regional and failure-domain tests with a real private store.

## What crosses into a webhook worker?

[Webhook selection](webhooks.md) compares the old queue, an updated worker before its migration, one index only and the fully indexed path. For each configuration, 17 fixtures ran on both Node 22 and 24, first with Node SQLite and then with the worker on local D1. The 272 outcomes include a missing event, an unknown stored type, one directory outage, an approval and restricted visibility. An independent Python program reconstructs the exact expected grants, disables, held rows, timers, notices, sends and queue settlements. It sorts different destinations by name. The service tests check each subscription's backlog order separately.

To rerun from `platform/`, use a checkout containing the primary control commit. The program deliberately records one simulated directory outage per invocation. All directories, transports and event rows are local fixtures. The commands below use the installed workspace packages and no service credentials.

```sh
pnpm build:packages
work=$(mktemp -d)
git show 8f3a2db:platform/apps/events/src/queue.ts > "$work/prior.ts"
node scripts/sdk-fanout-check.mjs --worker --legacy --prior "$work/prior.ts" > "$work/before.json"
node scripts/sdk-fanout-check.mjs --worker --legacy > "$work/fallback.json"
node scripts/sdk-fanout-check.mjs --worker --missingFinal > "$work/rolling.json"
node scripts/sdk-fanout-check.mjs --worker > "$work/current.json"
python3 -IBS scripts/sdk-fanout-evidence.py \
  --observe before "$work/before.json" --observe fallback "$work/fallback.json" \
  --observe rolling "$work/rolling.json" --observe current "$work/current.json"
python3 -IBS scripts/sdk-fanout-sql.py --check
```

Omit `--worker` to run the same comparison with Node SQLite. The [original worker source identity](evidence/webhooks-before-node24.json) is checked before loading it. The [new report](evidence/webhooks-current-d1-node24.json) also identifies the selection and contract sources. Confirm the application version and lockfile before comparing runtime measurements. The SQLite benchmark checks normalized SQL and binding counts against the worker reports. Its optional `--exact` requires an identical SQLite execution profile. The portable `--check` verifies candidate membership across different builds.

The installed test used `node scripts/sdk-filter-keys.mjs "$KIT/job-desk"` after a clean install. Node 20, 22 and 24 each matched [the same report](evidence/webhooks-keys.json). Of 1,728 subsets, only 27 preserved all endpoints across their respective inputs. Each of 162 single omissions had a concrete counterexample.

## Who still owns a delivery?

[Webhook delivery](webhooks.md) compares three admission configurations, four subscriber lookup paths, six physical layouts and two installed receiver tests. The scripts use local storage only. Use the repository command from `platform/`, after building the workspace and the installed Field Notes app. Set `KIT` to the installed kit root. Repeat with Node 22 and 24.

```sh
work=$(mktemp -d)
for unit in app backpressure failures queue; do
  git show "62d2347:platform/apps/events/src/$unit.ts" > "$work/$unit.ts"
done
node scripts/sdk-slot-check.mjs --worker \
  --prior "$work/backpressure.ts" > "$work/original.json"
node scripts/sdk-slot-check.mjs --worker --upgrade \
  --prior "$work/backpressure.ts" > "$work/migrated.json"
node scripts/sdk-slot-check.mjs --worker > "$work/claimed.json"
node scripts/sdk-queue-pressure.mjs > "$work/physical.json"
node scripts/sdk-inbox-replay.mjs "$KIT/field-notes" > "$work/inbox.json"
node scripts/sdk-inbox-replay.mjs --control "$work" \
  "$KIT/field-notes" > "$work/transition.json"
python3 -IBS scripts/sdk-slot-evidence.py \
  --observe "$work/original.json" --observe "$work/migrated.json" \
  --observe "$work/claimed.json" --observe "$work/physical.json" \
  --observe "$work/inbox.json" --observe "$work/transition.json"
pnpm --filter @admetos/events test
```

Omit `--worker` on the three admission commands to use Node SQLite. The trial with the old service on the new schema isolates migration overhead. Each of the 32 schedules checks the rows by workspace and subscription, waiting order, active ownership, dead letters, queue results and transport bounds. The checker accepts either winner in the last-place race. It compares logical results independently of time measurements. The [two runtimes](evidence/slots-current-d1-node24.json) and both stores agree. The [pressure runs](evidence/slots-pressure-node24.json) vary cap and initial backlog while holding the program constant.

**Correction to the first controls.** At `72c75e3` four mixed schedules used a bound number in a SQLite division. It rendered a subscription suffix like `2.0`, leaving the intended `2` empty. The replacement fixtures cast the divisor to integer and assert the joined count, stored labels and pause status for every group. The original 28 other results were unchanged apart from elapsed time. Use experiment 2 of the admission reports.

The earlier selection commands now use the current admission code in each case. The original queue imports a retired probe helper. The comparison fails if that path is reached. To repeat the historical 1.16 run exactly, supply `--admission "$work/backpressure.ts"` with `--prior` for each of the four paths. Use `8f3a2db` for the first queue source and `62d2347` for the other three. All 16 historical reports reproduced byte for byte. Compare the [current combined handler](evidence/slots-handlers-current-d1-node24.json) with [the earlier decisions](evidence/webhooks-current-d1-node24.json).

The [receiver](evidence/slots-inbox-node24.json) and [upgrade](evidence/slots-transition-node24.json) checks use the installed SDK and a service binding to the local inbox. Each test opens a temporary SQLite database and removes it afterwards. A queue refusal and two lost replies are deliberate. A database trigger changed local D1's affected row count from one to two on a successful probe. Checking for a positive result and reflecting trigger changes in the test adapter fixed a missed resume during the upgrade.

The standalone kit carries `checks/sdk-slot-evidence.py` and the retained reports. It can repeat the independent reconstruction. Worker execution and service fixtures require the repository. Neither run models a production provider's throughput, delivery delay or cost.

## What moves with a new project?

The [original Node 22](evidence/starter-before-node22.json) and [Node 24](evidence/starter-before-node24.json) runs used a kit built at `f922554`. Both needed a sample install to reach its local project creator. Each shared starter built and passed in its first location. After a move with its generated lock but without the sibling packages, all four fresh installs failed with a missing file. This is the intended boundary of relative dependencies.

The [revised Node 22](evidence/starter-after-node22.json) and [Node 24](evidence/starter-after-node24.json) runs used the creator recorded in `cb4c41f` on Linux x64. From a verified kit, each reviewed and generated two projects with spaces in the path and a separate app id. Each project installed and passed, then repeated the same checks from a different checkout with no adjacent kit. Every install used an empty npm cache with network resolution and dependency install scripts disabled. The plan matched every file, the independent package CLI and a second absolute path. No sample was installed.

| Generated project | Shared files and bytes | Portable files and bytes | Additional bytes |
|---|---:|---:|---:|
| `weather-status` · one read | 8 · 17,433 | 16 · 6,280,207 | 6,262,774 |
| `team-log` · notebook | 25 · 121,549 | 33 · 6,384,348 | 6,262,799 |

These builds predate the [webhook setup](registration.md) example. The 0.9 series planned 16 portable files for a read and 34 for a notebook. The 0.10 series adds `src/checks.ts` to the notebook, bringing its total to 35. Check the plan's own byte counts and digest for each new release.

The six archives with their notice used 6,259,492 bytes per portable project. The original columns exclude the lock produced later by `npm install`. The portable totals include a lock. Each app’s public manifest and private contract matched its original build byte for byte across both locations and both runtimes. A change to an archive, notice or generated file can change the totals and plan digest in another kit.

In a second test, four processes chose different products for one destination. Exactly one created a project. Every file matched that process’s response. The other three reported an existing destination. Repeating the operation preserved the winner. Each runtime produced 55 JSON responses, including 49 handled errors, two information requests and three plans. The independent Python reader accepted those responses and rejected 12 altered plans per runtime. A separate unit test interrupted writing after the first file, observed `incomplete` and verified that a retry preserved the file.

To repeat from the kit root, put the output outside the kit. The first pipe needs Python with `jsonschema==4.26.0`. The move and archived comparisons work without that library. The comparison intentionally allows archive sizes and review digests to change across repacks. Compare both runtimes on the **same kit** when checking those fields.

```sh
node checks/sdk-creator-check.mjs --frames | python3 -IB checks/sdk-creator-schema.py
node checks/sdk-starter-move.mjs . > ../moved.json
python3 -IBS checks/sdk-starter-evidence.py ../moved.json
```

These results cover the [local creator](project.md), its two included templates and this package set. They do not test arbitrary registries, operating systems, publishing rights or external service availability.

## One tool on an existing product

This table records the earlier inbox build. The [registration build](evidence/starter-registration.json) includes the webhook example. The [read-only starter](first-read.md) and the full notebook used the same packed 0.9.0 projects and compiler. Count template files, including tests, the README, compilation config and manifest writer. Exclude the generated package descriptor, lockfile, ignore rules, declarations, output and dependencies. Count LF characters. Entry lines cover only the contract and server. In the kit both installations resolve the same local archives. On the registry path JOSE is transitive. There is no SDK runtime dependency added by this choice.

| Measure | Field Notes | Job Desk |
|---|---:|---:|
| Template files · TypeScript sources | 23 · 12 | 6 · 3 |
| All template lines · contract and server | 2,167 · 152 | 301 · 119 |
| Tools · outbound events · access subscriptions | 3 · 1 · 8 | 1 · 0 · 8 |
| Contract bytes · gzip | 166,041 · 49,117 | 161,502 · 47,774 |
| Server bytes · gzip | 255,702 · 80,920 | 237,006 · 74,544 |
| Typed caller with gateway bytes · gzip | 197,212 · 59,794 | 182,436 · 55,239 |

The [original measurements](evidence/first-read-bundles.json) cover 21 notebook files. The [additional inbox example](evidence/inbox-bundles.json) adds two files, including a TypeScript source. The three measured notebook entry sizes are unchanged. Both comparisons use esbuild 0.28.2, ES2022, browser platform, bundled minified ESM, no externals, gzip level 9. The caller exports its typed helpers plus `connectGateway`. The bundles exclude the project's local hosts and test harness. Node 22.24 and 24.22 produced identical results. A reduction in template lines includes many demos and tests. The 18,696-byte server difference is far smaller proportionally. No developer time or remote latency was measured.

For the timing question a separate finite model starts after entry. It considers withdrawal, expiry, installation changes, grant refresh, target and unrelated updates, and five source bindings around the second check, capture and reply. Of 210,395 short ordered histories, 192,140 must avoid a source lookup. A further 10,953 encounter a mismatched source and 3,651 find no row. Only 3,651 return a matching value. An independent count grouped by relative order agreed. These counts come from a bounded research model, separate from the installed checks. It assumes serializable local observation. The study cannot establish roster freshness, distributed consistency or the rate of any case in production.

[Sixteen installed steps](evidence/first-read.json) ran with a person or an admitted agent as the main caller on memory and SQLite for each runtime. A separate workspace uses its own person in all four sequences. A change immediately after the first check can stop a lookup. An update after a successful read even mutates the fixture's original row. The returned version stays at 4 while the next read sees 5. Two jobs with different URNs share a home and return different versions. An inconsistent binding or invalid version yields an empty error. The typed caller also rejected an otherwise consistent success for the other job.

Run `node checks/sdk-first-read.mjs job-desk` from a kit with the read project installed and built. The repository's packed consumer also checks both template names, custom app ids at both length limits, HTTPS with a port, existing directories, invalid choices, compilation of the guide and cold offline installs. In the in-process platform test Accounts registers the manifest, installs it and supplies separate credentials for a person and an agent. The gateway and tool run with both MCP profiles. Each response preserves its untrusted label and omits the private log and installation. No live service, third-party deployment or model is involved.

## One job with simultaneous readers

The [read comparison](reads.md) uses the generated Job Desk service in a clean install. Both stores returned the same controlled counts on [Node 22](evidence/group-controlled-node22.json) and [Node 24](evidence/group-controlled-node24.json). Each run contains 67 workloads on memory and 67 on a separate local SQLite file per workload. This gives 268 runs with 8,952 requests. A wave can contain one or many callers. The test controls only the clock for scheduled callbacks. It leaves token verification, application authorization, admission, access updates, serialization and transactions in place. A local issuer supplies synthetic person and agent tokens. Each agent request carries its own attempt key.

The six-call cases include an edit, withdrawal from one kind of actor or both, an early cancellation, refresh and replacement, a missing or misdirected job, a failed transaction, a failed transaction with three separate denials, and shutdown. One limit test holds four different keys in the local queue. A second places the four-slot limit at the upstream cell. Both decline eight of twelve calls. The first does so after authorization, the second before it. The upstream gate charges all twelve before their home is known. Charges return to zero.

A second run uses the real clock on [Node 22](evidence/group-elapsed-node22.json) and [Node 24](evidence/group-elapsed-node24.json) on one Linux x64 logical CPU. Test memory and a file per configuration. Send 1, 8 or 64 requests to one job, with 1 or 64 KiB of padding in a private field. Compare direct calls with groups of up to 32 on the next microtask, up to 8 after 2 ms, or up to 32 after 2 or 8 ms. Full groups schedule immediately. Give each configuration a warm-up wave. Rotate and reverse the order over ten repetitions. Keep each caller's observed microseconds and time to the last response body. This yields 1,200 timed waves with 29,200 calls, excluding warm-ups. It includes in-process requests, instrumentation and credential checks. It cannot predict network, gateway, audience size or storage latency at another site.

The [first server](evidence/starter-group-control.json) included grouping whenever a project imported the example host. Its compressed size rose from 75,278 to 76,949 bytes. The [optional import](evidence/starter-group.json) brings the direct server to 75,381 and a bundle including the revised queue to 77,035. The client and declaration bundle stayed unchanged. The [SDK-only comparison](evidence/bundles-group.json) reports 218,691 minified bytes for the app entry and 223,555 with `groupReads`. Inspect server dependency selection in `e2e/scripts/sdk-starters.mjs`. The updated starter has six files under the same count as the earlier inbox comparison, 324 lines and 128 entry lines.

Separate conformance tests cover all 128 initial combinations from the read model on each storage engine, including expired credentials and records with the same home. The in-process Accounts test admits a person and agent together. A second pair waits while the job changes and only the agent loses permission. Each pair costs one product read and four permission decisions. Both gateway profiles returned the current version to the person. The bound resident exercises use the grouped handler for the narrow view. The [agent fixture](evidence/agent-read.json) matches the direct installation in both modes.

Run the [kit checks](reads.md) for the source listings, controlled runs, timing, scheduling and agent calls. The independent Python reader recalculates exact job keys, byte lengths, waiting groups, access counts, refusals and timing bounds. It also enumerates all feasible partitions of the small scheduling cases. A new timing study is checked for its own internal consistency. It need not reproduce the same wall times.

## A file at the Drive limit

**First, verify the grant.** The control at `4712ab8` returned `400 invalid_target` for a registered and installed product. `apps/accounts/test/sdk-drive.test.ts` now exercises the machine grant, the installation, both Drive registration orders, interactive access and refusal after withdrawal. It also sends the resulting token through the SDK to the Drive application with local storage doubles. A replacement after completion proves the distinction between an upload's version and the latest file. The Candor product exercises the same SDK behind its own port.

**Measure the client independently.** The installed package on [Node 22](evidence/attachment-node22.json) and [Node 24](evidence/attachment-node24.json) agreed on all 32 transfers from eight sources. Six cases hid an accepted part or completion response. The fixture generated 5,553,258,505 source bytes for preparation. It then generated 8,489,271,354 bytes on demand for the 32 transfer schedules, sharing a prepared input for each size. It never requested a range over 8 MiB. The counting service verified every transferred part. It retained digests and simulated previously accepted parts. Request and reply sizes count serialized bodies only. See [the full comparison](attachments.md) for permission checks and recovery costs.

The two Node runs used a 64 MiB V8 heap limit. Peak process resident memory was 185,728 KiB and 137,812 KiB respectively. The JavaScript heap excludes runtime overhead and some buffers. No Workers memory bound follows from this result. The [separate import](evidence/bundles-attachments.json) was 132,885 minified bytes and 40,165 bytes compressed for the browser target. Earlier entry costs stayed unchanged. The product uses this import on a trusted backend.

**Exercise storage.** The default integration test uses native Worker modules connected by a private binding. It runs the Drive HTTP application, local D1 with all eight Drive migrations and local R2. It checks zero bytes, 39 bytes and 8 MiB plus one. A separate opt-in run on [Node 22](evidence/attachment-service-node22.json) and [Node 24](evidence/attachment-service-node24.json) uses the same Worker configuration, a synthetic issuer and the 5 GiB maximum. It drops the successful first part and final completion replies. All 640 distinct parts reached Drive once, in order, across 41 advances. The service binding returned 689 responses including status, verification, signed URL acquisition and the full download. The transport withheld two from the client. Each upload matched the multipart checksum and each downloaded stream matched the independent digest of the entire source. One file and one version remained, accounting for 5 GiB used, no reservation and no part rows in D1.

Use a disposable machine with room for several GiB of local objects and runtime buffers. Run from `platform/` on a recent Node 22 or Node 24 after building the packages. Allow several minutes. The report path must be new.

```sh
run=$(mktemp -d)
ADMETOS_DRIVE_EXTENT=1 ADMETOS_DRIVE_RECEIPT="$run/worker.json" \
  pnpm --filter @admetos/e2e exec vitest run test/sdk-attachments.test.ts
python3 -IBS scripts/sdk-attachment-evidence.py --service "$run/worker.json"
```

The Worker exercise uses Miniflare on one host. It does not model deployed memory or subrequest ceilings, long-lived credential renewal, regional latency, scan quality, live quota, cost or sustainable throughput. The test intentionally drives many windows in one request. A deployment should budget each window and resume under fresh authority. Local storage and the emulator use resources outside the product isolate. The client counting test and full storage test answer different questions.

## Did this charge commit?

The [meter experiments](experiments.md) separate four questions. Can observation spend money? Can a total prove which step committed? How much work does a lookup take? When can reads start under the default quotas? All balances here are synthetic. No trial uses payment credentials or contacts a payment service.

**Observe without resubmitting.** On `3964597` the new inspection route returned 404. The old usage route returned 402 for a request with no funds, 201 for the same key after local funding and 200 for a replay after acceptance. Idempotency protects the committed debit. A second submission can still be the first successful write. The installed [meter](meter.md) exercise discards a seven-row report's reply, restores the saved plan and finds one debit of 700 micros with one observation. Run it with `node checks/sdk-meter-guide.mjs field-notes` in the kit.

**Distinguish receipts.** The independent workbench enumerated 46,080 small histories of two captures, a repeated or changed request, a release, an expiry sweep and an observation. The observation matched in 12,384, conflicted in 4,128 and found no record yet in 29,568. In 2,736 the operation committed later. In 1,536 the total already equalled the requested amount even though that key had no receipt. The study describes sequential possibilities. It assigns no probabilities.

The [resident](residents.md) tests interrupt the host in each durable phase. An unresolved provider call or debit stays with a recovery owner. Separately, `e2e/test/sdk-meter.test.ts` runs a product and Billing in two local Workers using D1. Two products install in two workspaces. Their 24 concurrent usage submissions yield four usage entries. Each installation then captures the same price twice with different keys and loses the second reply. Inspection after release finds eight distinct captures. Each wallet starts at 12,000 micros, ends at 7,400 with zero held and has eight request records. This exercises the grant and wallet paths with a local issuer. Provider and wallet commits remain independent.

**Measure the lookup.** The [SQLite run](evidence/meter-sql.json) used the Billing migrations and the service's point queries. Each synthetic job contributes one usage debit, a hold and a partial capture. At each of six sizes per layout, the sample includes the first job in every occupied app and workspace pair and up to 33 evenly spaced jobs. Across 137,849 sampled jobs and 1,516,339 point queries, an absent request took 14 virtual machine instructions. A match or conflict took 19, a ledger lookup 31 and a hold lookup 32. All three primary indexes reached four levels at a million jobs. Instruction counts omit work inside each instruction. They are specific to SQLite 3.53.1 and these queries.

| One million jobs | Apps installed across workspaces | Busiest app in one workspace | Busiest workspace | Ledger pages for that workspace | Database bytes |
|---|---:|---:|---:|---:|---:|
| One app and workspace | 1 | 1,000,000 | 1,000,000 | 6,001 | 1,467,305,984 |
| Half in one, rest spread | 32,761 | 500,000 | 500,000 | 3,001 | 1,429,209,088 |
| Eight apps across 4,096 | 32,768 | 31 | 245 | 2 | 1,411,969,024 |

A matching usage read retrieves the request and entry. A capture also retrieves the current hold. The 500-line ledger pages require other permission and omit the key even after a full walk. All layouts use one local database. Neither store latency nor the throughput of writes to a single wallet follows from the query plans.

**Calculate admission separately.** The installed limiter on [Node 22](evidence/meter-load-node22.json) and [Node 24](evidence/meter-load-node24.json) admitted 4,023,596 reads apiece in 28 simulated schedules. Eleven separate controls tried the first refill one millisecond early and were refused. Let `P` be the peak reads per app within a workspace and `W` the peak per workspace. For full initial buckets the last admission cannot precede `max(0, (P − 300) × 200, (W − 600) × 100)` milliseconds. The schedules reach this bound in all tested layouts.

One million observations for one app in one workspace need at least 55 h 32 m 20 s under these limits. Both the half-concentrated case and eight balanced apps in a single workspace take at least 27 h 45 m 40 s. The even spread fits the initial allowances. These are simulated admission times assuming healthy counters, no competing traffic and immediate service. No deployment should issue an unbounded burst. Respect the actual retry delay, bound concurrency and measure the store.

From `platform/` with `KIT` pointing at an installed kit, allow at least 3 GiB of temporary disk. The generator reads application migrations from the repository. In the kit, use `checks/` for the admission replay and the verifier. Calling the verifier with no argument checks the saved database and admission reports.

```sh
run=$(mktemp -d)
python3 -IBS scripts/sdk-meter-sql.py >"$run/meter.json"
python3 -IBS scripts/sdk-meter-evidence.py "$run/meter.json"
node scripts/sdk-meter-load.mjs "$KIT/field-notes" >"$run/reads.json"
python3 -IBS scripts/sdk-meter-evidence.py --admission "$run/reads.json"
```

## Can the authority retain every live counter?

The [earlier build](evidence/counter-prior-node22.json) used a single floating point timestamp per key. At midnight UTC on 27 December 2026, a full bucket for 17 calls per minute admitted 16. With a one-second window configured for 999,999 it admitted 1,024,000. The same tests in [Node 24](evidence/counter-prior-node24.json) agreed. Of 156 combinations of origin, maximum and window, 73 differed from exact burst or refill behavior.

**Count a fixed rate exactly.** Represent an outstanding deadline as `ready − spare / max` milliseconds. Keep `ready` integral and `0 ≤ spare < max`. After the bucket fully refills, start at the current millisecond with zero spare. One charge adds `windowMs / max`. Divide `windowMs − spare` by `max`, add the ceiling of that quotient to the whole deadline and carry the unused fraction forward. All products in a fraction comparison stay below one trillion. Compare the obligations before rounding the longest wait up to seconds. Policy changes are addressed in [versions](versions.md).

**Retain live entries.** In a two-place table, the earlier code could accept A and then B and C together. It could also accept A and B, forget A when C arrived, then accept A a second time before any refill. Each batch here uses one or two of A, B and C with one credit per key.

| All 7,776 five-batch histories at one instant | Earlier | Revised |
|---|---:|---:|
| Exceeded capacity | 1,215 | 0 |
| Lost a live key | 2,811 | 0 |
| Accepted a repeat | 627 | 0 |

The histories overlap. The [current Node 22](evidence/counter-node22.json) and [Node 24](evidence/counter-node24.json) packages also matched all 156 bursts, admitting 13,928,670 initial calls each. A separate model of four keys, two shared allowances and a change in rate reached 5,151 states over capacities 1, 2, 3, 4 and 8. The SDK matched all 64,935 decisions, including 5,722 with insufficient space. Each decision ran with and without explicit cleanup. A refusal was repeated one millisecond before eligibility and at the first eligible millisecond. The independent reader advances whole states and checks the earliest admissible time without the index.

A mixed [Node 22](evidence/counter-trace-node22.json) and [Node 24](evidence/counter-trace-node24.json) replay used an independent integer balance per key and sorted all unrequested obligations. On each runtime 94,127 of 1,048,576 decisions succeeded. A quota set the wait for 314,001 and table capacity set it for 640,448. A calendar clock with automatic cleanup and a relative clock with explicit cleanup agreed on every answer and delay. All 28 earlier [meter schedules](meter.md) also matched byte for byte on the corresponding runtimes.

**Measure the work.** Each named entry has a map lookup and an indexed heap position. For a batch of `b` distinct keys needing `k` places, at most `b − k` requested keys can be in the table. Examining the earliest `b` deadlines suffices to find `k` unrequested ones. The search keeps at most nine candidate positions. Normal admission removes at most eight idle entries and advances at most eight counters. An explicit `sweep` can clear the entire idle population.

The repository probes count reads, writes and deletions of numeric heap positions, excluding JavaScript map costs, allocation and garbage collection. At capacity `C` a conservative bound for one request is `96 + 16 × (5 × ceil(log₂ C) + 8)`. The initial candidates take at most 64 reads. Each of 16 changes follows at most one heap path. A downward step uses at most four reads and one write. The rest covers the endpoints and checks for idle roots. The [Node 22](evidence/counter-index-node22.json) and [Node 24](evidence/counter-index-node24.json) probes matched at seven sizes from eight through 262,144 places. At 50,000 the largest measured request used 641 accesses against a bound of 1,504. Refusals used at most 64 reads and zero writes.

| Three local trials with 50,000 places | Retained heap after filling, median MiB | CPU for 512 existing pairs, median ms | CPU for 6,250 eight-key replacements, median ms |
|---|---:|---:|---:|
| [Earlier Node 22](evidence/counter-prior-load-node22.json) | 4.04 | 373.54 | 91.89 |
| [Revised Node 22](evidence/counter-load-node22.json) | 7.49 | 5.41 | 144.96 |
| [Earlier Node 24](evidence/counter-prior-load-node24.json) | 4.05 | 479.34 | 101.85 |
| [Revised Node 24](evidence/counter-load-node24.json) | 7.51 | 2.50 | 188.99 |

The index costs space and makes full replacement slower. The earlier table could drop a live key during existing updates and peak at 50,001 in this test. The revised table retained 50,000 entries through a million additional two-key requests for new places at the same time. Each received a wait. The table could replace every entry after expiry. Heap deltas follow forced collections. CPU includes local request construction. These short samples do not measure Worker throughput, network delay or a process memory ceiling.

`e2e/test/sdk-counter.test.ts` sent concurrent requests through a local Worker and a Durable Object. The agent took 17, a person could still use the three remaining shared places, and a second workspace had its own full allowance. A fresh runtime restored the initial burst. Use the [operating guidance](operations.md) before relying on a deployment.

Run these checks from the installed kit. The third command compares long mixed traces. The load run uses explicit garbage collection. The index probe depends on private fields and runs only as `node scripts/sdk-counter-index.mjs` in the built platform repository.

```sh
node checks/sdk-counter-guide.mjs field-notes
node checks/sdk-counter.mjs field-notes > counter.json
node checks/sdk-counter-trace.mjs field-notes > trace.json
node --expose-gc checks/sdk-counter-load.mjs field-notes > load.json
python3 -IBS checks/sdk-counter-evidence.py counter.json trace.json load.json
```

## A fresh assignment under three limits

[Gate demand](demand.md) describes a simultaneous snapshot on interchangeable gates. One small reference used two workspaces, two cells and unresolved requests. Seven labels distinguish an unknown identity, two known workspaces without a cell and four complete pairs. Take every multiset through seven units and every triple of total, workspace and cell limits from the ranges 1–4, 1–3 and 1–3 respectively.

There were 3,432 input multisets and 123,552 comparisons. Every calculated minimum agreed with a direct search on a separate model and an independent Python count. The latter enumerates one gate's legal contents, then adds copies, keeping the first copy count at which each multiset appears. Removing the total, workspace or cell test would understate the minimum in 59,375, 23,145 or 9,102 comparisons respectively. This small study supplements the proof for arbitrary batch size.

For every comparison, the installed [Node 22](evidence/gate-demand-node22.json) and [Node 24](evidence/gate-demand-node24.json) checks constructed a placement at the minimum. They submitted the assigned units to local admission controllers, verified every charge and released 756,756 reservations per runtime. Removing one available copy gave a shortfall on each nonempty input. The reports agree on all optima. The [portable import](evidence/bundles-demand.json) for both functions used 7,338 minified browser bytes, 3,438 gzip, with no third-party runtime source.

| Additional rehearsal | Rows | Units | Busiest workspace | Busiest cell | Minimum gates |
|---|---:|---:|---:|---:|---:|
| Five in one group | 5 | 5 | 5 | 5 | 1 |
| Three repeated pairs | 3 | 6 | 4 | 4 | 2 |
| Burst across 1,024 workspaces | 12,500 | 150,000 | 156 | 132 | 293 |
| Even cycle | 65,536 | 65,536 | 2 | 2 | 2 |
| Compressed synthetic counts | 100 | 1,000,000,000 | 10,000,000 | 20,000,000 | 1,000 |

The burst sets limits of 512 total, 64 per workspace and 4 per cell on each gate. It uses 300 copies less 7 unavailable. The first three rehearsals also ran the local controller at every assigned slot. The even cycle places its one unfilled cell far from the final unmatched workspace to exercise a long alternating path. The last two cases check integer assignments without expanding them into live requests. The compressed billion uses caps of 1,000,000, 10,000 and 100,000. Its 100 rows stand for 100 distinct jobs with ten million requests each.

An independent bounded scheduling study also tried arriving requests in order. With two gates each permitting (2, 1, 1), first fit failed on 206 of 1,552 feasible orders. At limits (3, 2, 2) it failed on 12,978 of 121,928, including 588 where every workspace and cell was known. No failure rate in production follows from these counts. A plan for a fresh batch cannot move reservations already in use.

### Change the workspace distribution

Use the same million and billion counters as in the placement study, this time with a different synthetic workspace for each record. The installed scan uses workspace order and the C++ check uses numerical order. Both build the full histogram of 4,096 cells. For the [first million](evidence/gate-demand-million-independent.json) all 4,096 counts agreed across the independent scan, [Node 22](evidence/gate-demand-million-node22.json) and [Node 24](evidence/gate-demand-million-node24.json). The smallest cell held 192 and the largest 306. A separate aggregate control uses the earlier one-workspace [population](evidence/workload-ranges.json). Another concentrates the same total at one record.

The [billion-row C++ run](evidence/gate-demand-billion-independent.json) also agreed on the full histogram with [Node 22](evidence/gate-demand-billion-node22.json) and [Node 24](evidence/gate-demand-billion-node24.json). The smallest cell held 242,491 and the largest 246,192. The SDK scans took 3,570 and 2,745 seconds of wall time on a shared Linux machine. The processes peaked at 104,428 and 188,260 KiB of resident memory respectively. Each scan generated and placed every row. Both use `org_` followed by an unpadded integer to preserve the original trial. These synthetic routing labels are valid geometry inputs. Those below 10,000,000 are shorter than a registered Accounts workspace id. No enrollment, credential check or actual service call takes place.

Assume 1,024 identical copies with 24 unavailable, a million total reservations per copy, 1,000 per workspace and 244 per cell. These are illustrative arithmetic limits well outside any measured service level.

| Synthetic snapshot | Needed by total | By workspace | By cell | Minimum |
|---|---:|---:|---:|---:|
| One million requests, distinct workspaces | 1 | 1 | 2 | 2 |
| One billion requests, distinct workspaces | 1,000 | 1 | 1,009 | 1,009 |
| One billion requests, one workspace | 1,000 | 1,000,000 | 1,008 | 1,000,000 |
| One billion requests, one workspace and record | 1,000 | 1,000,000 | 4,098,361 | 4,098,361 |

With a billion separate workspaces the **total** fits exactly. The busiest cell still needs nine more gates. In this example, increasing the allowance for every cell from 244 to 247 per copy would also suffice arithmetically. This spends more of the cell budget. Check available headroom at the actual destination first.

The final row exceeds the supported fleet size. Increasing stateless gate counts would still leave that one ordered record with one writer. A product must manage contention there. Keep the number of simultaneous reservations, the user population and the number of ordered records distinct. Use [the kit checks](kit.md) to repeat the assignment tests and count exercise.

## Can two different layouts accept this batch?

The [mixed deployment](gate-pair.md) review used seven pairs of pools, eleven possible classifications per request and three choices of side eligibility. Each pool has homogeneous gates. The pairs vary cell splits, capacity, gate count and unavailability. For each pair, the [installed Node 22](evidence/gate-pair-node22.json) and [Node 24](evidence/gate-pair-node24.json) programs each tried all 66,045 multisets of zero through four units, including repeated rows.

An independent program assigned the requests to individual gates directly. For each input it recorded a bit for every achievable left total. It compared counts, the distribution of interval sizes and a digest of the masks in the same input order. The 462,315 decisions agreed. There were 193,026 fits, with 285,520 attainable totals and no gaps in an individual interval. Both installed runs constructed all of them and checked every gate. They also expanded the 269,289 conflicts back to their original rows, recomputed both bounds and compared the coefficients. Solving separately for workspaces and cells and intersecting their attainable totals would accept 2,096 impossible batches and 3,304 impossible totals.

Each runtime also replayed 103 reservations at every feasible total from 34 through 70, with two existing reservations entered first. All 3,811 slot acquisitions and releases went through the real local admission controllers. Releasing one ticket twice changed the count only once. A diagonal chain of 65,536 input rows forced a long reassignment without recursion through the flow paths. The earlier 123,552 identical-gate comparisons still passed after the two planners began sharing the same flow implementation.

| Installed run | Long chain | Find interval for 8,192 rows | Construct and check one large assignment | Peak process RSS for the whole suite |
|---|---:|---:|---:|---:|
| Node 22.24 | 1,703 ms | 257 ms | 9.80 s | 347,292 KiB |
| Node 24.22 | 664 ms | 87 ms | 5.38 s | 419,080 KiB |

The large assignment used one synthetic unit per profile in the earlier [13-bit population](evidence/workload-ranges.json). Each row groups homes with the same binding on both cuts. It retains one workspace and the exact child counts. It does not replay the billion individual operations. The interval was 484,559,360 through 491,520,000. At 488,039,680 on the left, the 1,020 gates needed 8,355,840 positive row entries. The left peaks were 976,080 units per gate and 240 per cell. Right peaks were 984,540 and 121. Separate losses on the left and right created deficits of 421 and 425 across the two hot prefixes. The busiest prefix held 245,818, leaving just 22 spare slots in the intact configuration.

One additional left gate allowed the same aggregate assignment after either loss, with 1,837,862 units differing by side between the two independent proposals. A right spare gave 1,829,564 differences. The special [matching construction](gate-pair.md) reduced those to 850 and 842 respectively, meeting lower bounds. The installed comparison expanded all four fixed proposals into physical allocations on the survivors. A separate calculation reconstructed each sequence of row counts and checked both peaks and all four digests. The figures count side choices for interchangeable, unsent units. They exclude physical reassignment within a side, movement of data and the cost of coordinating a live system.

Use [the kit replay](kit.md) for a fresh run. Durations are single local observations under shared CPU load. The [browser-targeted build](evidence/bundles-pair.json) measured 11,144 minified bytes, 4,866 gzip, for the two new functions together with their reachable dependencies. The original demand functions grew from 7,338 to 7,651 minified bytes. Neither bundle pulls in a third-party runtime.

## A save across eight service boundaries

The [registered rehearsal](experiments.md) exercises one new note, a receipt read and event publication. The real local Accounts, MCP and Events code runs alongside the generated Field Notes server and client. The credentials are test credentials. The storage ports use local SQLite and memory, the decision provider uses the in-process policy, and a local queue captures the work for later delivery. No external service receives a call.

The [Node 22](evidence/interruptions-node22.json) and [Node 24](evidence/interruptions-node24.json) results agree across both MCP versions and both caller types. Across eight 38-case matrices that makes 304 observations, 200 committed notes and 200 queued fan-outs.

Each matrix has one healthy control, four conditions at each boundary, a duplicate on four business paths and one delayed command. The conditions are an unavailable transport, HTTP 503 before dispatch, at least three seconds of added delay and loss of the response after service execution. For the receipt cases the gateway response to a successful save is also lost, forcing a recovery read. For the delayed command the product sees the change only after the first read completes.

| Step under observation | Requests made | Requests reaching the service |
|---|---:|---:|
| Submit command to MCP | 38 | 37 |
| Read installation directory | 37 | 35 |
| Ask for app access for listing and calling | 62 | 60 |
| List app tools | 31 | 29 |
| Call product save | 28 | 27 |
| Read product receipt | 91 | 90 |
| Ask for publisher grant | 31 | 29 |
| Publish event | 28 | 27 |

These are counts per 38-case matrix. The command path starts with the change and excludes initial reads, session setup and verification calls. The receipt count includes every automatic check plus two later observations per case. Publisher counts include scheduled retries. A duplicate increases deliveries at a boundary. An unavailable transport or a pre-dispatch error reduces them. A lost answer still counts as delivery.

- The caller received 17 exact results and six tool errors before the app could run the save. It tried immediate reconciliation 15 times. Four reads found a match, eight found no receipt and three reads failed.
- Later, 25 of the original operations matched a receipt and the product held exactly version 1. Thirteen controls had version 0 and no event. Only the test knows those deliveries were prevented. The first missing observation included **one late commit**. Repeating the caller workflow issued no additional command.
- Six publications needed another scheduled attempt. Events accepted 27 copies and queued 25 fan-outs. Duplicate delivery and loss of a successful acknowledgement each accounted for one extra acceptance. The bus log and the queue stop short of proving any subsequent recipient action.

The ordinary test uses short delays. To reproduce the measurements in a built checkout, create a fresh report directory and use this command from `platform/` for each Node major.

```sh
out=$(mktemp -d)
ADMETOS_INTERRUPTION_REPORTS="$out" pnpm --filter @admetos/e2e exec vitest run \
  test/demo.test.ts -t 'observes saves across' --maxWorkers=1
python3 -IBS scripts/sdk-interruptions.py --capture "$out" > "$out/results.json"
```

In a kit use `python3 -IBS checks/sdk-interruptions.py` to verify the retained observations. The checker computes expected requests, deliveries and effects at each step separately. It rejects disagreement between callers or protocol versions. Inspect the actual delays separately. They measure injected time, excluding service work.

**Scope.** This rehearsal disables downstream session and tool-list reuse to expose dependencies. An early run exhausted the local minute budget by packing independent cases together. The fixture now gives each case its own minute on the test limiter while retaining the actual limits. The separate [pressure tests](metrics.md) exercise saturation. These experiments do not reproduce a hosted network, stock traffic mix, provider costs, durable replication or forced loss of a region.

## Reproduce

Run from `platform/` with a clean checkout. Pin pnpm 10.28.0 and use Node 22.24 or Node 24, npm, Python 3.11+ with `venv` and Bash. Install Java 11+ for the pinned TLC runner. The direct SQLite experiments here used Node 24.22.3 and SQLite 3.54.1. The first run can need the network for packages and the verified TLC jar.

```sh
pnpm install --frozen-lockfile
pnpm sdk:check
pnpm typecheck
pnpm test
bash specs/tla/run.sh SdkCommit
bash specs/tla/run.sh SdkWake
bash specs/tla/run.sh SdkTransfer
bash scripts/sdk-geometry.sh > short.json
bash scripts/sdk-directory.sh > directory.json
bash scripts/sdk-delivery.sh > delivery.json
bash scripts/sdk-handoff.sh > handoff.json
bash scripts/sdk-retirement.sh > retirement.json
bash scripts/sdk-alarms.sh > alarms.json
bash scripts/sdk-owners.sh > owners.json
```

`pnpm sdk:check` rebuilds the packages, checks the 45 schemas, both API inventories, Python profile, base Python tests, wire examples and independent vectors and recalculates the retained [summary](evidence/summary.json). It does not rerun the billion or the load tests. For an additional independent structural check install `jsonschema==4.26.0` in a Python environment, then run `python3 -IB scripts/sdk-schema-interop.py`. Pass a kit directory as the final argument to check the extracted files.

Use an otherwise idle host for comparisons. The independent census uses a little-endian machine and a C++17 compiler. Budget at least 1 GiB for the full SDK census, additional space for package builds and enough local storage for temporary databases. Keep each output separate.

```sh
bash scripts/sdk-geometry.sh --billion > placement.json
python3 scripts/geometry-crosscheck.py placement.json > recount.json
bash scripts/sdk-capacity.sh > capacity.json
bash scripts/sdk-capacity.sh --joint > joint.json
bash scripts/sdk-owners.sh --full > trial-1.json
bash scripts/sdk-owners.sh --full --reverse > trial-2.json
bash scripts/sdk-owners.sh --full > trial-3.json
bash scripts/sdk-owners.sh --full --reverse > trial-4.json
```

To reuse a census, compile `scripts/geometry-crosscheck.cpp` with C++17 and optimization, capture its binary standard output and pass the file path as the final argument to either capacity command. `python3 -IB scripts/workload-ranges.py histograms.bin` emits the portable child counts from that file.

From the installed [developer kit](kit.md), run `node checks/sdk-history.mjs field-notes > history.json` to repeat the complete small-tree comparison and the six larger histories. The consumer test also compiles and executes the history chapter's example from the packed package.

For the routing comparison, build an additional kit from `f528da4` in its own worktree. Its router matches `4314bc9` and its API inventory includes the type-only import correction. Set `BASE` and `KIT` to absolute directories of installed kits, then run `node --expose-gc scripts/sdk-router.mjs "$BASE/field-notes" "$KIT/field-notes" > router.json` once on each runtime. Keep both kits on local disk.

Compare integer counts, digest values, reasons for holds and receipt bindings before comparing times. Preserve raw runs, including failures. Follow [the pilot gates](operations.md) before making a capacity or availability commitment. A billion real people would also require measured sign-in, installation, membership propagation, gateway and policy capacity, physical placement, data volume, fan-out, recovery, cost and abuse controls.
