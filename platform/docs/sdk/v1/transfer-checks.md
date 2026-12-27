# Verify a writer transfer

[Move a writer](transfer.md) · [Protocol](protocol.md) · [Test plan](experiments.md) · [Placement census](verification.md)

**27 December 2026 · Linux x64 · Node 22.24.0 and 24.22.3 · SQLite 3.54.1**

Can an operator move the busiest group in the one-billion-profile census without putting the other 4,095 groups through the copy? Yes, for these independent synthetic records. This check materialized **245,818** profiles and two shared rows on disk. It exercised one source and two destinations locally. It does not measure live users, simultaneous transfers, physical power loss or a network.

## Measure one group

Select the lowest twelve-bit prefix attaining the maximum in [the complete census](evidence/geometry-crosscheck.json). A second C++ pass emits all home and profile number pairs in `011000011101`. A separate Python implementation checked the coordinate of each profile and the counts of all 4,096 homes in the group. The selected file is 1,966,544 bytes. Its SHA-256 is `83f67d925528539f0c61cd0fa343e451e20057e7a4667b62f3135efd4507c291`.

Each profile gets a versioned record with a decimal id, a one-letter status and a repeated multilingual biography. Both children need the agent withdrawal and the pending person erasure with its exact due time. Change the status and version of every 64th profile in source primary-key order. This changes **3,841** records without changing their lengths.

| Stored image | Profiles | Total rows | Logical bytes |
|---|---:|---:|---:|
| Source | 245,818 | 245,820 | 145,224,568 |
| Left | 123,090 | 123,092 | 72,719,152 |
| Right | 122,728 | 122,730 | 72,505,652 |
| Present on both | 0 | 2 | 236 |

The left plus right totals equal the parent plus shared rows and bytes. Both original record addresses and scheduled shared data remain intact. Counts alone cannot establish this. The independent replay reconstructs ordered tuples, both digests, changed positions, checkpoints and encoded traffic.

## Compare transfer strategies

The [first implementation](evidence/transfer-peak-node22.json) compared whole windows of 32 source rows. The [grouped copy](evidence/transfer-grouped-peak-node22.json) uses up to 512 source rows and reuses individual tuples on a difference. Every cold trial writes the changed state once to empty destinations. Every seeded trial first copies the old state during service.

| Peak group, stopped copy only | Tuples sent | Request and reply bytes | Round trips |
|---|---:|---:|---:|
| Cold, 32 | 245,822 | 167,506,940 | 15,368 |
| Seeded, compare 32 | 63,474 | 54,001,521 | 19,209 |
| Cold, 512 | 245,822 | 157,236,036 | 964 |
| Seeded, reuse 512 | 3,841 | 15,952,672 | 1,920 |

The last line costs another **157,236,036 bytes before stopping**. Total copy traffic rises to 173,188,708 bytes. The stopped pass used 4,383,662 bytes of requests and 11,569,010 bytes of replies. Most of that reply traffic was prior row fingerprints. The largest reply was 13,652 bytes. A slow reverse link or an expensive round trip can change the choice. The grouped cold pass used 482 calls on each side. With reuse the sides needed 959 and 961 calls. Model those counts separately if the two sides can overlap.

Measure configuration, commitment and activation separately. One plan encoding was 387 bytes and one stop 820 bytes before distribution to each destination. The two seal calls used 636 bytes including replies. The two independent reads to open used 3,566 bytes. All counts cover compact JSON bodies. Connection setup, framing, authentication, file provisioning, checkpoints outside the adapter and retries add costs.

### Local work still matters

The source scanned 245,820 data rows to stop, 491,640 during grouped copying and 245,820 to retire. With reuse the destinations scanned another 490,307 local rows during the stopped copy to compare and then reread changed windows. Each also verifies its full image when sealing and opening. Both seeded destination files and the source totaled 336,740,352 bytes at the post-copy checkpoint. This excludes temporary journals and backups. SQLite retained the size of the retired source after logical deletion.

In the recorded comparison, grouped cold copying alone took 23.443 s on Node 22 and 20.871 s on Node 24. Reuse took 27.836 s and 21.031 s on the same respective runtimes. These single runs share a machine, with local callbacks and variable scheduling. Adding a pre-copy to save network traffic did not reduce either observed local copy time. Phase timings and peak process memory are observations. There is no latency threshold here.

## Try less and more change

| Input and strategy | Tuples sent | Stopped bytes | Round trips |
|---|---:|---:|---:|
| Five profiles, cold 512 | 9 | 5,608 | 4 |
| 4,096, cold 512 | 4,100 | 2,579,994 | 20 |
| Unchanged, reuse 512 | 0 | 13,212 | 20 |
| First 64 edited, reuse 512 | 64 | 79,894 | 22 |
| Every 64th edited, compare 32 | 1,078 | 899,108 | 324 |
| Every 64th edited, compare 512 | 4,098 | 2,589,934 | 36 |
| Every 64th edited, reuse 512 | 64 | 267,721 | 36 |
| Every 64th edited, reuse 1,024 | 64 | 257,112 | 20 |
| All edited, reuse 512 | 4,096 | 2,780,552 | 38 |
| All edited, replace 512 | 4,100 | 2,579,992 | 20 |

All but the first row use the same 4,096-profile population. All but the two cold rows begin with an earlier copy. The comparison also covers replacing keys, deleting half the keys and reducing the window to one row. Sending one changed row at a time can cost more than sending everything. In the earlier control, one-row comparisons on the dispersed edits sent only 64 tuples but required 8,266 exchanges and 5,730,131 bytes.

## Check recovery independently

The process exercise runs the installed Field Notes service with a test issuer. Each of three participants owns one local SQLite file and a private child channel. It waits for the operating system to confirm each process exit. It starts 25 child processes across two attempts on each runtime.

- Stop the first retirement before its local commit, retaining both promises. Interrupt cancellation on either side of the local commit. Confirm that an old stop cannot open either file.
- Interrupt a reservation, start, replacement, stop, patch, seal, retirement and opening immediately before and after a local commit. After retirement leave the source unreachable. Observe both refusals. Recover its original decision from disk and complete the two openings.
- Replay four original agent operations and four person operations. Recover all eight original receipts and deliver all eight existing event ids to a recording bus. Check the obsolete source handle. This is a count in this run. Production delivery remains at least once.

A separate TLA+ model checked **2,698 states** for a stopped source, two attempts, four distinct destination identities, stale receipts and restartable activation. Seven deliberate rule changes caused the required failures. Five reachability checks reproduced repair, an edit before renewal, stale observations, one live child and successful recovery after a lost read. Eventual activation requires a committed source, reliable storage, eventual access to its decision and fair retries that can finish opening each side. An outage can last indefinitely otherwise.

## Repeat the checks

From a trusted kit, install and build Field Notes as in [the transfer guide](transfer.md). Keep the output files outside the sample. The following commands run the small workloads, the executable listings and the interruption checks. The last command replays the saved reports for both runtimes. By default it checks the peak cases for agreement, counts and control messages only.

```sh
node checks/sdk-transfer-guide.mjs field-notes
node checks/sdk-transfer-crash.mjs field-notes
node checks/sdk-transfer.mjs field-notes --grouped > small.json
python3 -IBS checks/sdk-transfer-evidence.py
```

For full content replay use the verified selected file or generate it with a C++17 compiler and Python 3.12 on a little-endian host. Allow time for two passes over the billion-profile input and local space for all three files plus journals. Use a new filename for the selection.

```sh
c++ -std=c++17 -O3 checks/geometry-crosscheck.cpp -o counter
python3 -IBS checks/sdk-transfer-peak.py ./counter peak.bin
python3 -IBS checks/sdk-transfer-evidence.py --peak peak.bin
node checks/sdk-transfer.mjs field-notes --grouped peak.bin > peak.json
```

Save one output for each Node major version. Supply the matching pair, Node 22 first, to `python3 -IBS checks/sdk-transfer-evidence.py n22.json n24.json --peak peak.bin`. Omit `--peak` for the small comparison. Omit `--grouped` from the Node command for the 32-row comparison. The historical control uses adapter `1e59e03` and workload `27d01be`. Later adapters can do different local SQL work on direct replacement. Compare the same code on both runtimes.

Run `bash checks/tla/run.sh SdkTransfer` with Java 11+ and the pinned TLA+ tools 1.7.4 jar. Set `TLA2TOOLS` to a trusted local copy for offline use. Without a cached jar the runner downloads and verifies it. The repository also has `e2e/test/sdk-writer-transfer.test.ts` for both SQLite drivers and `packages/contracts/test/writer-transfer.test.ts` for wire invariants.

| Saved observations | Node 22 | Node 24 |
|---|---|---|
| Window comparison | [Small](evidence/transfer-small-node22.json) · [Peak](evidence/transfer-peak-node22.json) | [Small](evidence/transfer-small-node24.json) · [Peak](evidence/transfer-peak-node24.json) |
| Grouping and row reuse | [Small](evidence/transfer-grouped-node22.json) · [Peak](evidence/transfer-grouped-peak-node22.json) | [Small](evidence/transfer-grouped-node24.json) · [Peak](evidence/transfer-grouped-peak-node24.json) |
| Process recovery | [19 exits](evidence/transfer-process-node22.json) | [19 exits](evidence/transfer-process-node24.json) |
