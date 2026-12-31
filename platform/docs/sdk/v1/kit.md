# Admetos application developer kit

Preview 0.10.0-rc.1 · Architecture v1.25 · 28 December 2026

Use Node 22.24 or Node 24 and npm. Follow the [security and migration guide](assurance.md) to authenticate the archive before extraction. In the fresh directory run `node verify.mjs --clean` before installing anything. Both projects work offline. After an install, `node verify.mjs` still checks the sources and excludes generated build and dependency directories.

## Create your own project

From a trusted kit, use a fresh directory. No sample install is required. Stop on errors.

```sh
node verify.mjs
node create.mjs ../reports --template read
cd ../reports
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Use `--template notes` for an app that saves records and can recover a lost reply. Each project carries six pinned packages, a lock and licence notices. You can move it to a different checkout. Keep `vendor/` with it. [Create a project](project.md) covers custom origins, dry runs and agent review. These commands leave the shared samples intact.

## Read one job from an existing product

```sh
node verify.mjs
cd job-desk
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Look for `A person and an enrolled agent read job demo at version 2.` Use [Start with one read](first-read.md) to adapt the lookup and permission checks to your product. Return to the kit root and run `node checks/sdk-first-read.mjs job-desk` to compare memory and SQLite, including a permission change and two jobs at the same home.

For [many readers of one job](reads.md), run `node checks/sdk-group-guide.mjs job-desk` from the kit root with a trusted copy of this guide. It compiles both server examples in a temporary project. Run `python3 -IBS checks/sdk-group-evidence.py` to check the archived reads independently.

For [one verified agent read](residents.md), run `node checks/sdk-agent-read.mjs job-desk` from the kit root. Observe what reaches a provider when the record matches, the job is different, or the model declines. `python3 -IBS checks/sdk-resident-evidence.py` checks the retained host observations. The private resident runtime remains in the platform repository.

## Build and operate a notebook

Start at the kit root. Field Notes includes all the demos below.

```sh
node verify.mjs
cd field-notes
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Keep `packs/` next to both `job-desk/` and `field-notes/`. The three Admetos tarballs and their three external dependencies install from local files, even with an empty npm cache. No network, account, secret, cloud resources or payment are needed. `packs/vendor/NOTICE.md` lists versions, licences and integrity values. The file inventory detects changes. It cannot authenticate the source.

A successful run prints `One saved note, one receipt and one event.`, checks the app and its publisher, and validates `dist/admetos-app.json`. The delivery tests deliberately cause failed requests to a local test bus. Look for the ten passing `delivery.` lines at the end.

To review an uncertain save, follow [Operations](operations.md). From the kit root, `python3 -IBS checks/sdk-interruptions.py` compares the retained service results. The [verification notes](verification.md) give the full workspace command to exercise the services again.

Run `npm run demo:web` to sign in two browsers, save a reading preference, sign one browser out and end the other through a signed notice. The [web guide](web.md) explains each server route and how to test the one-owner logout operation with real SQLite files. These tests use local fixtures.

Try `npm run dev` for a local read-only agent. Type `/schema get` or copy the example read. Use `/quit` and start again with `npm run dev -- --edit` to edit synthetic data. An MCP client can instead launch `node dev.mjs --stdio` after the build. Every process gets a new in-memory workspace. For the per-request protocol add `--modern`. See `architecture/local.md` and `architecture/mcp.md`. Run `node checks/sdk-local.mjs field-notes` at the kit root to check both interfaces.

Run `npm run demo:agent` to watch a bounded agent submit one reviewed change. The first setup stops when the second descriptor changes on the app's page. After restoring the local fixture, the example blocks two unreviewed actions before dispatch. A second turn rejects the first turn's late reply. The model fixture receives a projected read and proposes text for the host to check. A test gateway loses a successful reply. The trusted caller reopens its own SQLite file and matches the receipt without a second save. A different edit then waits for approval. Another restart illustrates a [fresh host decision and a durable reservation](approvals.md).

Run `npm run demo:webhook` to [set up a signed receiver](registration.md). The key becomes readable before activation. The first notification ends a membership before the simulated transport loses its reply. Inspect the same registration, then retire it. From the kit root, `python3 -IBS checks/sdk-registration-evidence.py` checks the archived service and database results.

Run `npm run demo:inbox` to repeat an incoming item after a restart and a missing acknowledgement. The local source simulates a product destination that reads and marks separately. The agent MCP inbox marks immediately. See [how to choose a reader](adoption.md).

To compare [webhook subscriptions](webhooks.md), run `node checks/sdk-filter-keys.mjs field-notes` from the kit root after installing the full starter. Use `python3 -IBS checks/sdk-fanout-evidence.py` to reconstruct expected queue outcomes, then `python3 -IBS checks/sdk-fanout-sql.py --check` to run the SQLite comparisons offline. `python3 -IBS checks/sdk-slot-evidence.py` checks the recorded admission, backlog, installed inbox and service upgrade results against expected work.

Run `npm run demo:worker` to count task completions through the installed pull client, lose an acknowledgement and recover after a SQLite restart. The fixture simulates Events. See [Run a pull worker](consumers.md) for the service contract, local authority and scheduling choices.

Run `npm run demo:graph` for a two-product workflow. The host requests one task title, verifies a labelled source, reviews the proposed note and publishes a fixed card and link. See `architecture/shared.md` before using any real data. From the kit root run `python3 -IBS checks/sdk-graph-evidence.py` to check the retained publication and read comparisons. The full local D1 replay uses the platform checkout.

For a private Workers deployment, `field-notes/src/owner.ts` connects the typed save handler to a durable actor timer. The service host supplies private storage, policy, a current directory and a publisher. Read `architecture/operations.md` before connecting a real tenant.

Run `npm run test:owners` for an on-disk example. Five notes move from one writer to two within a temporary directory. The test uses the built-in SQLite driver. It checks person and agent access, recovers the five receipts and refuses the old writer. Four prepared receipts retire while the ordinary one and all five queued events survive. The final check [imports five notes into a different workspace](portability.md), grants access separately and confirms that old receipts stayed behind. See `architecture/owners.md` for the operating limits.

Run `npm run test:ranges` to divide a shared home. In this fixture a person and an agent in separate workspaces use the same operation key. Check the receipts on two writers and again after [returning to one writer](contraction.md). From the kit root use `python3 -IBS checks/sdk-range-suite.py` for the small placement and migration tests. See `architecture/ranges.md` and `architecture/range-checks.md` for limits, platforms and larger replays.

After building Field Notes, run `node checks/sdk-vocabulary.mjs field-notes` to replay the portable record names. Run `node checks/sdk-assurance-guide.mjs field-notes` from the kit root. The check compiles the [review examples](assurance.md), compares two distinct role listings and confirms the stateful profile blocks a manifest-only test.

From the kit root run `node checks/sdk-counter-guide.mjs field-notes` to share one workspace allowance between a person and an agent. Check the retained [capacity measurements](verification.md) with `python3 -IBS checks/sdk-counter-evidence.py`.

## Attach a file

Try [application metering](meter.md) with `node checks/sdk-meter-guide.mjs field-notes`. The example loses a reply and recovers one charge by reading the exact original request. It uses synthetic amounts and a private test service entirely inside the process. Run `python3 -IBS checks/sdk-meter-evidence.py` to check the index and workload observations.

Use [product attachments](attachments.md) with the installed Field Notes dependencies. Run `node checks/sdk-attachment-guide.mjs field-notes` at the kit root to compile the examples, resume after a missing reply and check the version before serving. The fixture supplies local OAuth and Drive responses. `python3 -IBS checks/sdk-attachment-evidence.py` independently replays the archived counts and digests up to 5 GiB. Expect a full pass over several GiB of generated input. The guide also includes a smaller exercise.

## Move a writer

From the kit root after installing and building Field Notes, try [two forms of subdivision](transfer.md). The Linux process check independently stops and reopens the three participants. It uses synthetic calls and temporary files. It terminates only the children it starts.

```sh
node checks/sdk-transfer-guide.mjs field-notes
node checks/sdk-transfer-crash.mjs field-notes
python3 -IBS checks/sdk-transfer-evidence.py
```

For the [peak group replay](transfer-checks.md), prepare the selected profile file with a separate C++ census or use a verified copy. The optional TLA+ checks under `checks/tla/` require Java and the pinned tools jar. See the same guide for the offline procedure.

## Check service measurements

The [metrics guide](metrics.md) adds a local observer to the generated service. After installing and building Field Notes, use these offline checks from the kit root. The first pair produces three JSON bodies and verifies the measurements with Python's standard library. The second checks placements and 16,878 short histories against a separate implementation.

```sh
node checks/sdk-metrics.mjs field-notes > metrics.json
python3 -IBS checks/sdk-metrics.py metrics.json
node checks/sdk-pressure.mjs field-notes --small > pressure.json
python3 -IBS checks/sdk-pressure.py --check pressure.json
```

Omit `--small` to include the million-record streams. Use `python3 -IBS checks/sdk-pressure.py --generate` to reconstruct the full independent reference. To check interoperability in a separate environment with `opentelemetry-proto==1.46.2` and `protobuf==7.37.1` installed, run `python -IB checks/sdk-metrics.py metrics.json --protobuf`. No exporter or network listener is needed.

## Reproduce the profile census

From the kit root after installing Field Notes, run `node checks/sdk-census.mjs field-notes > placement-small.json`. The six local runs cover 5, 1,000 and 1,000,000 profiles, different workspaces, concurrent counting and a single hot record. The script checks every group histogram against the retained results. It uses no service calls.

For a complete [billion-profile placement](geometry.md) and an independent recount, budget at least 1 GiB of free memory and allow several minutes per run on a multicore host. Use a little-endian machine. The second command needs Python 3 and `g++` with C++17 support. The SDK run uses three workers. Timing and resident memory depend on the host.

```sh
node checks/sdk-census.mjs field-notes --billion > placement.json
python3 -IBS checks/geometry-crosscheck.py placement.json > independent.json
```

Compare the home and group digests, the 245,818 profiles in the busiest group and the two child counts after splitting group zero. See [verification](verification.md) for what was measured and the separate assumptions about activity. No user accounts are created.

## Rehearse a fresh assignment

The [gate demand guide](demand.md) compares a fixed batch with the capacity left when a number of identical gateways are unavailable. From the kit root after installing Field Notes, use Node and Python 3.11+ to compare the packaged solver with direct enumeration of legal placements.

```sh
node checks/sdk-demand.mjs field-notes --small > assignments.json
python3 -IBS checks/sdk-demand.py --check assignments.json
```

Omit `--small` for the full assignment check, including 150,000 actual local gate reservations, an even cycle of 65,536 input rows and a billion units represented by 100 counts. For the separate one-row-per-workspace check, use a little-endian machine with a C++17 compiler. Run `node checks/sdk-demand-population.mjs field-notes > census.json` followed by `python3 -IBS checks/sdk-demand-population.py census.json`. The default is one million workspaces. To request a billion, add `--billion` to both commands. Allow hours for that full scan. No real tenant, server or gateway is created.

## Compare two versions under load

The [two-layout guide](gate-pair.md) includes a running request among three calls. Use the installed SDK to try 49,980 small assignments and compare every attainable left total with a direct search.

```sh
node checks/sdk-gate-pair.mjs field-notes --small > pair.json
python3 -IBS checks/sdk-gate-pair.py --check pair.json
```

Omit `--small` to check 462,315 cases, a long chain of 65,536 rows and the effects of losing one gate on a billion synthetic units. This uses a recorded 8,192-cell census. Run `python3 -IBS checks/sdk-gate-pair.py` to review both archived runtimes without constructing the allocations again.

## Compare membership placements

Use [the directory guide](directory.md) to decide whether one owner, a private check per request or grouping fits the product. After building Field Notes run the small transport and compare its checks, body lengths and lower bounds independently.

```sh
node checks/sdk-directory-batches.mjs field-notes --small > calls.json
python3 -IBS checks/sdk-directory-evidence.py --check calls.json
```

Omit `--small` for all 180 measurements on the current runtime. Run `python3 -IBS checks/sdk-directory-evidence.py` to check both archived runtime reports. For the independent contact calculation, see [Replay the placement decisions](range-checks.md).

## Compare an existing product

After installing and building Field Notes, run `node checks/sdk-adoption.mjs field-notes` from the kit root. It compares a complete local catalog and a filtered example with the command-line reports. Run `python3 -IBS checks/sdk-adoption.py` to check the eleven archived product and starter observations. Follow `architecture/adoption.md` to substitute your own local files. No network access or credentials are needed.

## Review a release

The build writes a public discovery manifest and a **private** `field-notes/.admetos/contract.v1.json`. Retain a reviewed copy in private storage. To exercise the comparison with an intentional change, run `node checks/sdk-contract-review.mjs field-notes` from the kit root after `npm test`. It compares 2,401 pairs of record schemas and checks that an edit to agent permission, the operation key and conditional writes is visible under an unchanged policy digest. See `architecture/versions.md` for deployment and rollback checks.

To check a rolling deployment, run `node checks/sdk-fleet.mjs field-notes` at the kit root. The installed SDK checks 12,500 small windows, tests both stages for 236 transition failures and measures seven examples. They range from one position to a compressed million. See `architecture/fleet.md` for the supervisor assumptions and limits.

Run `node checks/sdk-history.mjs field-notes` from the kit root to compare four ways of retaining or retiring capacity. The check enumerates 83,316 small histories and price combinations. It also replays six synthetic days from the archived census and checks 4,096 intervals that reach the full address depth. See `architecture/history.md` for the pricing assumptions and a case where waiting costs more.

## Share packages between applications

From `field-notes/` after the install, choose a fresh directory and a non-reserved id.

```sh
npx --no-install admetos-create ../team-log --id team-log --origin https://log.example.org --packs ../packs
cd ../team-log
npm install --offline --ignore-scripts --no-audit --no-fund
npm test
```

This version uses relative paths. Keep `packs/` beside your project. Add `--portable` to the creation command to carry a private copy and a lock, then install with `npm ci` in place of `npm install`. The generator writes a private project with the same three packages. It never registers or hosts your app. Use the `field-notes/README.md` guide in your copy to adapt the contract, permissions, storage, agent client and delivery schedule.

## Try the native Python caller

To try the [Python agent](python.md) on its own, use Python 3.11+ with `venv` and `sqlite3`. Run from the kit root with an unused environment path.

```sh
python3 -m venv ../agent-env
../agent-env/bin/python -IB -m pip install --no-index --no-deps python/*.whl
../agent-env/bin/python -B python/notes.py
```

The synthetic service saves once and loses its reply. The agent reopens its journal and matches the receipt. The base wheel works offline. After `npm test` in `field-notes/`, you can compare both callers with `../agent-env/bin/python -IB checks/sdk-python-cross.py field-notes --check` from the kit root. Keep your own product contract and generated bindings private.

## Optional test with a Python MCP client

Run from the extracted kit root after `npm test`. This separate integration test uses Python 3.12 and Bash. The optional Python dependencies need access to a package index or preloaded wheels. They are outside the offline npm installation.

```sh
temp="$(mktemp -d)"
for v in 1.30.0 2.4.1; do
  python3 -m venv "$temp/$v"
  py="$temp/$v/bin/python"
  "$py" -m pip install --only-binary=:all: -r "checks/sdk-mcp-$v.txt"
  "$py" -IB checks/sdk-connector.py field-notes --check architecture/evidence
  "$py" -IB checks/sdk-stdio.py field-notes --check architecture/evidence
  "$py" -IB checks/sdk-stdio.py field-notes --modern --check architecture/evidence
done
```

The official Python clients contact the example service over a local test pipe. They use a mock issuer, recover a lost save reply by reading its receipt, distinguish a replay from a conflict, and check agent withdrawal and event delivery. The second script uses standard MCP stdio, including a fresh process after an edit. Compare against the originals before editing the starter. A different app id changes the expected receipt. Never expose the fixture or supply production credentials.

The wire comparison uses only the installed Node project. Run `node checks/sdk-mcp-wire.mjs field-notes --check architecture/mcp-wire.json` at the kit root. This compares six transcripts with 384 reads across both protocols. Run `node checks/sdk-contract-review.mjs field-notes --check architecture/contract-review.json` to verify the version, CLI outcomes, full contract digests and 2,401 compatibility comparisons.

## Read next

- `architecture/README.md` maps the SDK and its decisions. It contains the guide from `platform/docs/sdk/v1/` and the proposed architecture decisions in `architecture/decision.md` and `architecture/gateway-decision.md`. Source paths in the text refer to the companion source checkout.
- `architecture/discovery.md` walks through product search, descriptor review and the optional single-page check for an agent.
- `architecture/protocol.md` explains authenticated calls, ambiguous outcomes, agent activity and lifecycle handling.
- `architecture/geometry.md` works from a single owner through a billion synthetic addresses. `architecture/verification.md` records the evidence and its limits.
- `schemas/` contains the machine-readable wire shapes. Use the runtime validators too. The package tarballs contain the public TypeScript declarations and licences.

The sample hosts a downstream tools service in the test process. Real installations require an HTTPS host, an operator registration, a workspace install, current authorization and durable storage. Keep credentials server-side. Review `architecture/operations.md` before a pilot.
