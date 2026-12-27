# Replay the placement decisions

[Architecture](README.md) · [Ordered ranges](ranges.md) · [Experiments](experiments.md) · [Verification](verification.md)

These checks run against an **installed consumer**. Use a fresh [developer kit](kit.md) after `npm ci` and `npm test`. Run the commands below from the extracted kit root. They use synthetic identities and private files on the local machine. No workspace credentials, service access or deployed writers are needed.

## Select the scope

| Goal | Procedure |
|---|---|
| See two workspaces share a home | `npm --prefix field-notes run test:ranges` |
| Cross-check the archived results | `python3 -IBS checks/sdk-range-evidence.py` |
| Recalculate all small plans, compare the two index types and interrupt disposable writers on Linux | `python3 -IBS checks/sdk-range-suite.py` |
| Repeat a transfer with 512 open SQLite sources on Linux | `python3 -IBS checks/sdk-range-suite.py --scale archive` |
| Rebuild a population and verify its routing | Use `--scale million` or `--scale billion` with a new output directory as below. |

Use recent Node 22 or 24, Python 3.12 and a little-endian host. The complete procedure was exercised on Linux x64. The small suite skips the archive and forced-stop exercises on other systems. The optional independent schema check uses `jsonschema==4.26.0`. The population procedures additionally use `g++` with C++17 support.

From the source checkout, substitute `scripts/` for `checks/` and supply the absolute path to a separately installed `field-notes` project as the suite's first argument. Neither location needs a local TypeScript build to repeat the calculations.

## Check the small examples

The main interval suite handles both index choices, every return order through eight writers, a small cost grid, one narrow archive and four disposable migrations on Linux. To investigate one result separately, run the relevant command.

```sh
ev=architecture/evidence
python3 -IBS checks/sdk-intervals.py
node checks/sdk-range-cuts.mjs field-notes --peak --check "$ev/range-peak-cuts.json"
node checks/sdk-growth-cuts.mjs field-notes --check "$ev/growth-order-node22.json"
node checks/sdk-range-pressure.mjs field-notes --check "$ev/range-pressure-node22.json"
node checks/sdk-growth-size.mjs field-notes --check "$ev/growth-size-node22.json"
node checks/sdk-range-contraction.mjs field-notes --check "$ev/contraction-orders-node22.json"
node checks/sdk-range-price.mjs field-notes --small --check "$ev/contraction-prices-node22.json"
```

- Add `--pages` before `--check` on either cut comparison to test the page source. The same expected decisions apply. The first compares every subset of gaps in 21,844 populations. The second retains every initial subset and varies migration budgets across 106,095 requests.
- The reservation grid counts 47,872 changes and 118,784 releases. The size check uses a single compressed run of `2^53 − 1` unit records and seven position counts. No database of that size is built.
- `python3 -IB checks/sdk-schema-interop.py` with the optional dependency checks the [partition](../../../schemas/range-partition.v1.schema.json), [writer](../../../schemas/owner-binding.v2.schema.json) [split](../../../schemas/owner-split.v2.schema.json) and [join](../../../schemas/owner-join.v1.schema.json) alongside the other SDK schemas. The separate interval reader checks the 39 fixtures that passed structural validation, including semantic refusals.
- `node checks/sdk-range-move.mjs field-notes` on Linux uses the 104 synthetic ids of the busiest home in [this census](evidence/ranges-billion-independent.json). It stops three of its own disposable child processes during copy, immediately before commit and immediately after commit. A Python reader reconstructs the permanent decisions, old files, new files and schedules without the SDK. Compare the `outcomes` field to [the retained run](evidence/growth-move-node22.json). This exercises process loss under SQLite's rollback journal. Power loss, unreliable devices, restoration, network storage and regional failover need separate tests.

- On Linux run that last command with `--join` for a fixed return and `--plan` for the priced return. Each adds four forced stops to the original three. Compare `outcomes` with [fixed](evidence/contraction-node22.json) or [priced](evidence/contraction-plan-node22.json) recovery. Every trial uses only its own temporary files and processes.
- Use `--archive` to compare the one-writer and eight-writer [file](portability.md) from the same records. Check the independent Python file, interrupt three destination imports and run ordinary person and agent reads. Compare `outcomes` to [the retained transfer](evidence/archive-move-node22.json).
- Remove `--small` on the cost grid to run the complete 172,440-case comparison. The deepest histories have their own optional check below. Allow several GiB of memory. Both modes use synthetic decisions in memory.

```sh
node checks/sdk-range-price.mjs field-notes --check "$ev/contraction-prices-node22.json"
node --max-old-space-size=4096 checks/sdk-range-depth.mjs field-notes --max --check "$ev/contraction-depth-node22.json"
```

## Read a file larger than the process

The small suite runs the [single writer](evidence/archive-size-one-node22.json) case. The separate [wide trial](evidence/archive-size-wide-node22.json) uses one process with 512 open source files, at least 3 GiB of free space in a temporary directory and an independent Python reader. Use Linux with enough descriptors. The harness limits V8 to a 48 MiB old space and a 4 MiB semi-space. It checks the measured heap limit separately. Allow time for several passes over the full file.

```sh
python3 -IBS checks/sdk-range-suite.py --scale archive --output ../archive-results
```

Use a fresh output directory. The command checks `outcomes` against the retained result. Inspect `observed` in `archive-size-wide.json` for the local process peak in KiB and samples in bytes. Timing, memory consumption and the Node version may vary. The database files and synthetic records are temporary.

## Recalculate the population

Start with one million. A fresh run retains the reports and generated observations in a new directory. Select `--workers` from 1 to 8 for the two full SDK scans. The other checks run sequentially. Each additional worker can require hundreds of MiB for full address histograms.

```sh
work="$(mktemp -d)"
python3 -IBS checks/sdk-range-suite.py --scale million --workers 2 --output "$work/million"
```

To repeat at full size, replace `million` in the command and output path with `billion`. Reserve several GiB of free disk and memory and allow hours for the full scans. The dense file alone contains one billion bytes. Keep the output outside the verified kit. The suite compares decisions and digests. Run times and high-water memory use are descriptive observations, with no timing threshold.

1. **Count and place.** The SDK visits every profile to determine home totals, collects the selected homes on a second pass, then applies the 4,096-position count directory to every profile. `sdk-ranges-recount.py` compiles `geometry-crosscheck.cpp`, builds an independent census, finds nearest prefixes and checks counts, activity, ordinals and every selected cut against both JSON reports.
2. **Minimize the free peak.** `sdk-range-peak.mjs` finds the exact ordered ranks of the popular profiles and inspects both neighboring keys at the chosen boundaries. The Python reader uses the independent C++ ordering, verifies the pricing and reconstructs the failed threshold.
3. **Keep the deployed cut.** `sdk-growth-recount.py` writes a histogram, ranks of the popular records and the full contents of the selected homes. It solves each original writer separately and uses a heap to find the global price. The SDK sees the observations and limits. It independently calculates its cuts. The comparison covers 53 requests at one million and 54 at one billion. `sdk-growth-compare.mjs` then runs fresh processes in the order single, reuse, reuse, single. Each result must match the independent result.
4. **Compare the cost of returning.** Reuse the histogram and popular ranks on 65,536 identical regions in two different histories. `sdk-range-shrink.mjs` asks the installed SDK for each plan. `sdk-range-shrink.py` considers only eligible active siblings in a priority queue and checks the ordered steps, price, depth and reference digests for both trees.
5. **Vary every weight.** `sdk-dense-recount.py` generates the bytes with `sdk-dense.cpp`. The independent reader stores one total every 250 ranks, uses short linear scans, prices the original writers and resolves selected keys. The SDK verifies the input byte by byte and uses 4,096-entry pages. Every neighboring weight differs. Both free plans and 16 retained-boundary requests are compared.

The [retained comparisons](verification.md) include complete directory and peak results on Node 22 and Node 24, with a repeated run for one runtime in each case. Compare the whole `outcomes` object. Execution times, worker counts and memory observations can differ. The separate [demand exercise](demand.md) varies both the workspace and record id. Keep that population distinct from the one-workspace ordering input used here.

To repeat just the planner against the saved observations, point `dir` to the completed output. These checks do not re-enumerate every original profile.

```sh
dir="$work/million"
node checks/sdk-growth.mjs field-notes "$dir/growth" --reuse --check "$dir/growth-recount.json"
node checks/sdk-growth.mjs field-notes "$dir/dense" --dense --check "$dir/dense-recount.json"
node checks/sdk-growth-compare.mjs field-notes "$dir/growth" "$dir/growth-recount.json"
ev=architecture/evidence
node checks/sdk-range-shrink.mjs field-notes "$dir/growth" --check "$ev/contraction-million-independent.json"
node checks/sdk-range-shrink.mjs field-notes "$dir/growth" --chain --check "$ev/contraction-million-independent.json"
python3 -IBS checks/sdk-range-shrink.py --inputs "$dir/growth" --check "$ev/contraction-million-independent.json"
```

## Place principals beside records

The first check uses the installed SDK. The second independently builds counts, checks the contact matrix and proves a one-to-one assignment at each of five depths. Use a little-endian host, a C++17 compiler, Python 3.12 and enough temporary space for four arrays of 16,777,216 four-byte integers and the assignment inputs. Allow 1 GiB of temporary storage and at least 1 GiB of available memory even for the five-profile case. The program keeps the same cut for every sample.

```sh
node checks/sdk-locality.mjs field-notes 5 > contacts.json
python3 -IBS checks/sdk-locality.py five --installed contacts.json \
  --check architecture/evidence/locality-five-independent.json
```

Use `1000000` and `million`, or `1000000000` and `billion`, in **all** corresponding positions. The billion run places one billion profiles, one billion people and ten million distinct agents. It can take hours. To avoid re-running placement when checking a second installation, keep the output of the independent counter locally and reuse it.

```sh
c++ -std=c++17 -O3 checks/geometry-crosscheck.cpp -o counter
./counter --locality --million > million.bin
node checks/sdk-locality.mjs field-notes 1000000 > million.json
python3 -IBS checks/sdk-locality.py million --counts million.bin \
  --installed million.json --check architecture/evidence/locality-million-independent.json
```

For a quick comparison of the archived populations, run `python3 -IBS checks/sdk-locality-evidence.py`. To include the installed [Node 22](evidence/locality-billion-node22.json) and [Node 24](evidence/locality-billion-node24.json) billion results in a fresh independent pass, omit `--million` when running the counter.

```sh
./counter --locality > billion.bin
python3 -IBS checks/sdk-locality.py billion --counts billion.bin \
  --installed architecture/evidence/locality-billion-node22.json \
  --installed architecture/evidence/locality-billion-node24.json \
  --check architecture/evidence/locality-billion-independent.json
```

The raw file holds four consecutive tables of unsigned 32-bit counts. Verify the population, the two principal-home histograms and both contact matrices, including their empty positions. The result reports the digest of each assignment and its prices. It verifies the optimal score against an independent enumeration on 533 small inputs and checks three corrupted certificates. The [placement guide](directory.md) explains which costs a placement can change.

Run `node checks/sdk-directory-waves.mjs field-notes` for the separate same-wave bounds. These use `demo`, one through 4,096 workspaces and at most 256 questions in each wave. The [private transport comparison](kit.md) uses the installed application's actual id, checks permissions and permits a wait between arrivals. Grouping can reduce envelope count without moving either owner.

## Copy the busiest prefix

The [independent transfer replay](transfer-checks.md) uses a separate selection from the census. It takes all 245,818 profiles under prefix `011000011101` and checks each home. Compare it with the 104-profile experiment inside the busiest individual home above. Both preserve the complete workspace and record key.

## Inspect a discrepancy

Check the installation, [public declarations](api.json), population, workload, ordering, snapshot and source digests before looking at time or memory. Compare `histogram` first, then the hot-rank digest or dense byte digest. Compare the counts at the original boundaries and the unit budget. Finally compare the selected loads, rank neighbors, key boundaries, rejected threshold and copy schedule. The compact digest for a window covers the numeric loads, rank marks, concrete cuts and first failed trial in that order.

A disagreement is a failed reproduction. Preserve the original inputs, runtime, script revision and failing report. A trial with a different policy, cost model or transaction engine belongs under a new hypothesis in [experiments](experiments.md). None of these runs establish a live traffic limit, a service level, a migration duration or permission to move a writer.
