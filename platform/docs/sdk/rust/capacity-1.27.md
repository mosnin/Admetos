# Capacity · A busy job and its neighbor

**Architecture 1.27 · Rust 0.1.0-preview.2 · Local experiment, 31 December 2026**

[Architecture](architecture-1.27.md) · [Admission tests](../../../rust/sdk/tests/record_limits.rs) · [Read exercise](first-read-1.27.md) · [Pilot checklist](migration-1.27.md)

**Keep the record limit off by default.** If many reads wait for one serial owner, try a per-record limit below the surrounding cell limit. Measure completions for both the busy record and its neighbors. A limit can free slots for other work. It can also turn useful work into refusals while spare capacity exists.

## Separate identity from placement

| Question | Key or evidence | Why |
|---|---|---|
| Which object is this? | The exact workspace and URN | Identical URNs can occur in different workspaces. |
| Where should it go? | A 24-bit home and a versioned cell layout | Many distinct records share a home. One home routes to one cell at a time. |
| Who can serve it? | Current ownership and writer fence | Reassigning a placement budget has no effect on the durable fence. |
| Who may see it? | Current identity, grant, enrollment and policy inside the owner | A permit controls occupancy only. |
| How much may run? | A shared process gate plus infrastructure-wide controls | Every independent gate has its own allowance. |

Start with one cell. Splitting cells can spread independent homes. It cannot divide the requests for one record, separate two records with the same home, give the database more connections or retire a writer. At one billion records, a 24-bit space averages about 60 records per home even under uniform placement. A large population and a large number of simultaneous operations are different quantities. The [earlier geometry census](adoption-1.26.md#scale-evidence-and-its-boundary) and this experiment measure different properties.

A small model with six records and two layouts reached 59 states with 278 transitions. In four groups, even complete workspace, cell and home totals hid different answers to the next admission question. After reserving one of two same-home records, those totals cannot identify which record is full. Of 850 sets of three candidate operations, 93 passed pairwise checks and still could not run together. In a cell with two slots, every pair can fit while all three cannot. This is why the ledger tracks identities separately and applies the related checks under one lock.

## Budget accounting

[The gate](../../../rust/sdk/src/admission.rs) keeps one short critical section per transition. The [ledger](../../../rust/sdk/src/admission/ledger.rs) has no application callbacks or database calls. Credentials and owner locks stay outside it.

1. Charge the process before expensive identity verification.
2. Charge the verified workspace.
3. Route the full assignment against the current layout. Check the cell and then the optional exact-record ceiling. Reject a zero limit. An enclosing budget can bind first.
4. On a hold, release earlier reservations. On success, retain the permit while the synchronous owner runs. The host must also bound network buffering, untrusted clients and response processing outside that interval.
5. A regroup projects active homes into a new layout and checks all cell ceilings before adopting it. The record charges survive. The old permit keeps its original route for inspection. Release uses the current accounting cell.

There is no preallocated table for a billion users. With `T` total slots, there are at most `T` live workspace entries, `T` active homes, `T` occupied cells and, if enabled, `T` distinct record entries. Each live record charge can retain bounded text for its full identity. Keys must stay out of routine telemetry. The maps use ordered trees. Ordinary updates take logarithmic map operations plus key and layout work. Regroup visits every active home while holding the lock. Measure that pause before choosing a high ceiling. A single process mutex is a potential contention point.

An independent interpreter compared 680,400 small reservation histories with both Rust builds. Each comparison included holds, releases, regrouping and drained state. The 194,400 histories with the additional limit off also matched both installed TypeScript lines on Node 22 and 24. A ceiling of two cannot bind before a cell or workspace ceiling of two. A separate profile with enclosing limits of three exercised that case. Finite agreement leaves other layouts, request histories and deployments unproved.

## Force a specific order

Use two distinct jobs in one workspace with the same home, 6,461,956. Three workers ask for the busy job. Each holds a permit while waiting on its own record’s transaction lock. A fourth worker then requests the other job. Hold the first transaction until that neighbor has a decision. Both records have a separate lock. The process and workspace limits are eight. The cell has three slots. All requests are ordinary reads by a person or an enrolled agent through Rust or MCP.

| Per record | Busy job completed | Neighbor completed | Total completed |
|---|---:|---:|---:|
| Off | 3,072 of 3,072 | 0 of 1,024 | 3,072 of 4,096 |
| 1 | 1,024 of 3,072 | 1,024 of 1,024 | 2,048 of 4,096 |
| 2 | 2,048 of 3,072 | 1,024 of 1,024 | 3,072 of 4,096 |

Each row combines 1,024 groups of four calls. The order was deliberately forced. One or 4,096 starting cells, a switch between those layouts or no switch, four caller rotations and both compilers produced the same pattern. Both complete runs gave the table above. Every rejected request stopped before the owner. Each successful read opened, loaded and finished once. All charges drained. These counts demonstrate isolation in this ordering. They do not imply lower latency or higher throughput.

## Schedule arrivals independently

A second exercise gives every lane 512 opportunities, one every two milliseconds, staggered by 250 microseconds. A lane that loses a full interval skips that slot. The denominator includes those misses and all capacity holds. No automatic retries. The neighbor arrives first or last. The busy owner adds either no delay or a one millisecond sleep inside its lock. Each process uses one cell. Six blocks cover all orderings of the three limits on Rust 1.89.0 and 1.101.0. The Linux worker has a quota of four CPUs. Each process warms up before measurement.

Each series includes 144 processes and 294,912 scheduled opportunities. The second series repeats the first after moving the same reserved application IDs to a compiled data file. That change altered the test executables. The order, delays, compilers, corpus and limits stayed fixed. Keep the two series separate. Neither compares compiler speed.

| Series | Completed | Held before owner | Missed without a request |
|---|---:|---:|---:|
| Initial | 212,539 | 42,589 | 39,784 |
| Repeat | 212,131 | 43,324 | 39,457 |

For every combination of compiler, order and block, subtract the completions at the default limit from those at the stated ceiling. Each entry below gives the **median change** and full range across 24 matched pairs. Each pair gives the busy job 1,536 opportunities and the neighbor 512. A positive sign means more completions. A fractional median is the average of two central differences.

| Delay | Limit | Job | Initial | Repeat |
|---|---:|---|---|---|
| None | 1 | Busy | −46 (−201 to +68) | −50 (−167 to +135) |
| None | 1 | Neighbor | −1.5 (−62 to +45) | +3.5 (−45 to +67) |
| None | 2 | Busy | −2 (−125 to +123) | +0.5 (−146 to +232) |
| None | 2 | Neighbor | +1.5 (−58 to +55) | −3 (−98 to +75) |
| 1 ms | 1 | Busy | −163 (−241 to −81) | −151.5 (−249 to −115) |
| 1 ms | 1 | Neighbor | +318 (+253 to +372) | +315.5 (+210 to +346) |
| 1 ms | 2 | Busy | −14 (−102 to +65) | +8.5 (−103 to +46) |
| 1 ms | 2 | Neighbor | +325.5 (+255 to +351) | +318.5 (+259 to +344) |

**Interpretation.** With a delayed owner, the limit of two helped the neighbor in all 48 paired comparisons. The busy job won some and lost others. A limit of one cost the busy job completions in every delayed comparison. With no added delay, the effect of either ceiling on the neighbor changed sign. In the repeat, a limit of two removed all 7,604 neighbor capacity holds in the delayed setting. The neighbor still missed 432 scheduled arrivals.

A successful read’s latency starts when the request runs. A skipped arrival has no such latency. With the delay and limit of two, the median paired change in the neighbor’s successful 99th percentile was +0.082 ms initially and −0.070 ms on repeat. There is no consistent latency gain. The credible benefit in this example is the larger number of completed neighbor reads under a specific form of contention. The experiments do not establish a general fairness guarantee or a production setting.

## Measure your own owner

- Start with no extra limit. Measure the busiest record, another record in the same cell, and another workspace. Use synthetic traffic at a controlled arrival rate and retain skipped arrivals.
- Keep total capacity, request mix, owner cost and client deadlines fixed. Compare lower ceilings in varying order. Separate successful reads, authorized empty results, policy refusals, capacity holds, misses and uncertain results.
- Measure time waiting for the owner, time under the transaction, latency among successes and total completion per scheduled opportunity. A faster percentile among fewer successes can conceal lost work.
- Repeat with separate processes, pool saturation, regrouping, restarts, withdrawal, caller cancellation and a slower shared dependency. A per-record limit cannot fix a bottleneck common to every record.
- Choose an explicit success objective for both records before the test. Monitor refusals, fairness and retained state. Drain before replacing limits. Keep the previous configuration available.

For the first check in an application, run `cargo test --frozen -p admetos-sdk --test record_limits` and `cargo test --frozen -p admetos-sdk --example assigned-read` from `platform/rust`. The [read cases](../../../rust/inventory/reads-1.27.jsonl) show precisely when a hold prevents an owner lookup and when a failed closing clock suppresses the decision.
