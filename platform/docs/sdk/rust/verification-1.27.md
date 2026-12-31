# Verification record · Architecture 1.27

**Rust 0.1.0-preview.2 · 31 December 2026 · Isolated Linux fixtures**

[Repeat the checks](../../../rust/checks/README.md) · [Original product inventory](adoption-1.26.md) · [Capacity study](capacity-1.27.md) · [Upgrade](migration-1.27.md)

The recommended starting point is a single product-approved read in a test workspace. The evidence below supports an internal engineering trial. It confers no production grants, certifies no live installation and moves no existing product to Rust.

## What crossed the boundary

The compatibility study ran all eight combinations of the following dimensions. It used the same Rust source, separate build outputs, frozen Cargo locks, freshly installed application kits and a matching Python 3.11 agent environment.

| Dimension | Choices |
|---|---|
| Native compiler | 1.89.0 and 1.101.0 on x86-64 Linux |
| JavaScript runtime | Node 22.24.0 and 24.22.3 |
| Application reference | Primary `0.10.0` with 28 scopes and launch `0.10.0-rc.1` with 30 scopes |

The TypeScript contract, application and conformance packages built from source matched the installed distribution files on each line. A previous local build of the test issuer was stale. The service runs mounted the matching verified distribution read-only and used the SQLite module for each Node ABI. The [interface check](../../../rust/checks/interfaces.py) compared public declarations, the Python wheel and the platform inventories. The [service check](../../../rust/checks/services.py) compared the actual installed Python source against that wheel.

| Boundary | Evidence per combination | Scope of the result |
|---|---|---|
| [Language coverage](interfaces-1.26.md) | 57 TypeScript paths and two Python imports. 19 native, 8 peer, 21 existing and 11 host responsibilities. | An inventory match does not imply feature parity. |
| [Application declarations](../../../rust/checks/desk.mjs) | Installed Job Desk and Field Notes contracts matched the reviewed pins. 14 reserved application IDs agreed with the native input. | New declarations require separate review and approval. |
| [Application snapshots](../../../rust/checks/manifests.mjs) | 39 signed person cases, 30 signed agent cases, 165 refusals and 69 callers denied after key retirement. All 4,512 placements agreed. | Archived declarations and synthetic credentials. No live product calls. |
| [Geometry](../../../rust/checks/differential.mjs) | 16,384 rows in 128 batches across 25 depths. Also checked invalid inputs, layouts, owners and ranges. | Deterministic placement and accounting only. |
| [MCP clients](../../../rust/checks/stdio.mjs) | 48 calls in 12 sessions. Four discovery cases contacted no products. | Tested client families and fixtures only. |
| [Agent calls](../../../rust/checks/resident.py) | 12 cases agreed between stream and HTTP. | Each host still selects its own trusted assignment and obtains current authority. |
| [Accounts and Events](../../../rust/checks/services.py) | Both identity shapes passed. One signed removal matched the local receiver. | Synthetic identities. No external issuer trust was established. |
| [Direct product flow](../../../rust/checks/gateway.py) | One commit and event, inspection, replay, logout and four denials. | A separate writing fixture exercises recovery. The status service is read-only. |
| [Gateway recovery](../../../rust/checks/gateway.py) | Two sessions, two saves, two outbox entries and one lost reply. Three publication attempts produced two acceptances, one retry and two fan-outs. | The test journal cannot prove atomicity or delivery on a product’s own database. |

All eight installed-kit and local-service runs completed. The observed application outcomes agreed across the eight comparisons with runtime labels, captures and build provenance considered separately. Repeating a fixture across versions increases compatibility coverage. It does not add products to the [earlier adoption study](adoption-1.26.md). No product was enrolled or migrated.

## Tests that changed the design

| Observation | Change | Durable check |
|---|---|---|
| A busy record and a neighbor can share a workspace, home and cell | Add an optional limit for the exact record. Keep the original constructor and default behavior. | [Admission tests](../../../rust/sdk/tests/record_limits.rs) and [capacity results](capacity-1.27.md) |
| The first native implementation returned a record hold after the closing clock failed. The MCP path withheld the result. | Apply the last time check to both the owner result and a record or cell hold. | [Assigned read tests](../../../rust/sdk/examples/job/assigned.rs) and the four affected native rows in the [case set](../../../rust/inventory/reads-1.27.jsonl) |
| The platform check searched a private Rust declaration that moved during the module split | Compile [one data file](../../../rust/sdk/src/status/reserved-apps.v1.json) for the native snapshot and compare it with both the built and the packaged platform registry. | [Built platform check](../../../rust/checks/registry.mjs), installed comparison and [behavior tests](../../../rust/sdk/examples/job/checks.rs) |
| The first host snippet omitted public documentation required by the starter | Document the functions and compile the guide in a clean consumer project. | [Tutorial check](../../../scripts/sdk-rust/tutorial.py) |

## Read outcomes

[The executable](../../../rust/sdk/examples/job/observations.rs) ran both unkeyed transports for a person and an agent. It varied current or withdrawn authority, enrollment, attempt requirements, finalization and clock failure. It also varied record presence, occupancy and the record limit. The [independent expectation](../../../rust/checks/observations.py) compares every outcome and guard count in order.

| Outcome | Calls | What the host can conclude |
|---|---:|---|
| Returned | 20 | A checked projection can leave. |
| Absent | 20 | The lookup completed with current authorization and no row. |
| Refused | 160 | The caller receives no record. |
| Uncertain | 88 | Even a candidate answer or capacity decision must be withheld. |
| Capacity | 48 | The owner transaction did not open. |

These 336 cases deliberately repeat conditions. Their distribution is a property of the test design. It cannot estimate incident rates or customer behavior. The keyed MCP path has separate checks.

## Locked dependencies

Both lockfiles retained their third-party versions and checksums. The verified starter graph includes 54 registry packages. The workspace graph covers all 72. The two exact directory mirrors matched the approved content inventories, including checksum metadata. The mirror controls accepted five clean reads and rejected ten altered inputs per layout.

On 31 December 2026 the [offline advisory comparison](../../../rust/checks/supply.py) found no matching affected version in the workspace lockfile using the following public snapshots. A digest identifies the bytes used. An upstream update can change the result.

| Catalog | Observed entries | SHA-256 of the input archive |
|---|---:|---|
| OSV crates.io ZIP | 3,399 advisory files | `4b6aefe18d5c2d932da4cfd3afbbf785145e2f661597e9bdf946e4bdeebbba50` |
| RustSec advisory database | 2,845 archive entries including directories | `d5bef23e78c880ac1495e360954db831dfdae4d85e71caca4a2a420772a5bf34` |

This checks published version ranges supported by the reader. It cannot establish the safety of native code, configuration, integration code, other runtimes or future advisories. Refresh the comparison before promotion.

## Evidence still required

- **Product adaptation.** The replay covered 39 snapshots of 14 applications, 282 object declarations and 1,898 tool policies. All eight runs matched the earlier results for their Node version. Of 47 candidate observations, 41 described reads and six described writes. None satisfied all four descriptor conditions in the earlier review. Repeated snapshots can represent the same tool. An assigned status read cannot silently adopt a wider tool, write, approval or history query.
- **Deployment controls.** Verify the real issuer, retirement and revocation history, transport limits, agent provisioning, record selection, serialization, deadlines, restoration and audit controls for each product. A successful fixture does not verify a live endpoint.
- **Supply chain.** Authenticate the source and toolchain, check both dependency graphs and refresh advisory data for the exact release. Include native libraries, deployment images and the production transport.
- **Scale.** The geometry census covers a large population of synthetic keys. The contention study covers two records on one machine. Establish throughput, tail latency, isolation under skew, regional failure and recovery objectives separately before a rollout.
