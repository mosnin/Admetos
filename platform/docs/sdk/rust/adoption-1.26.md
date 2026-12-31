# Adopting the Rust SDK · Architecture 1.26

**29 December 2026 · Internal evaluation · `0.1.0-preview.1`**

[Decision 0081](../../adr/0081-native-application-sdk.md) · [Build a backend](../../../rust/README.md) · [Language boundaries](interfaces-1.26.md) · [Operations](operations-1.26.md) · [Offline builds](offline-1.26.md) · [Your first read](first-read-1.26.md) · [Architecture](architecture-1.26.md)

## Recommendation

Start a new read service with the [Job Desk starter](../../../rust/starter/README.md). An existing backend can adopt [geometry](../../../rust/geometry/src/lib.rs) alone, check placement in memory, then discard the result. A product that wants Rust to serve its data should choose one read, review its contract and run the existing owner against synthetic requests first. Keep one owner for each record and leave production traffic where it is during comparison.

The case for Rust is strongest when a service has to bound work, preserve identity across changes in placement, and keep an explicit transaction around authorization, data and recovery. Browser sessions, model integrations, account issuance and operational controls still need their owners.

**Automatic migration would be a mistake.** The two existing kit lines can load and exercise the native examples. Across 39 manifest snapshots from 14 applications, 47 policies qualify for closer review. Zero of those 47 had all four necessary properties in an observed listing. Nothing in this review changes which application, person or agent can call a tool.

## Pick a path

| Goal | Start with | Evidence to collect before proceeding |
|---|---|---|
| Compare routing | `Address::new`, a pinned `Geometry`, exact boundaries | Full address, home, cell and layout revision match for each fixture, including colliding homes. Keep writer lookup separate. |
| Add a Rust service | Job Desk, one named read, one reviewed contract | Verify caller, current grant, target, projection, per-workspace budget and withdrawal. Keep discovery closed until separately authorized. |
| Move an existing read | A single caller's listing, `policy_fit`, `review_descriptor` and the product's actual predicates | Prove the target means the same object. Require the original row and field permissions. Compare signed synthetic calls and all denial paths. |
| Add an agent | An explicit agent declaration, Govern and the application's enrollment | Confirm the host assignment before dispatch. Remove the enrollment while work is pending. The product must refuse the next protected operation. |
| Move a conditional writer | [Field Notes](../../../rust/examples/field-notes/src/demo.rs) and an application-owned store | Exercise restart, lost replies, replay, stale versions, ownership change, a retired key, deactivation and event redelivery. Require a recovery plan for outstanding operations. |
| Keep a current browser or Python client | Its existing SDK and the [interface map](interfaces-1.26.md) | Verify the exact method, arguments, identity, protocol revision and response with the actual host. |

## What the product inventory tells us

The local survey counted 164,529 tracked file entries across 86 source snapshots from 30 repositories, including one selected baseline per repository. Repeated historical files count again. Seven snapshots from two repositories contained Rust. The four identified packages were desktop and system helpers. No reviewed manifest or lockfile already bound those helpers to an Admetos Rust SDK. This is a source inventory. It cannot establish every deployed language or external dependency.

The narrower SDK comparison uses the 39 snapshots where an application declaration was available. It covers 282 object declarations and 1,898 tool policies. A policy present in three revisions contributes three observations.

| First applicable policy result | Observations | Treatment |
|---|---:|---|
| No target argument | 1,358 | Preserve the existing collection, query or non-record semantics. |
| Additional policy fields | 222 | Keep the declared obligations with their existing enforcer. |
| External effect | 168 | Keep the current approval, delivery and reconciliation flow. |
| Destructive effect | 103 | Keep the existing destructive operation contract. |
| Record read | 41 | Review the actual input, output, scopes and product decision. |
| Record write | 6 | Also review the operation key, preconditions, receipt and recovery. |

The manifests included the required agent scope for 44 of these 47 candidates. That screen cannot tell us whether an agent is enrolled, has a seat, can see the tool or may access the selected row.

Only ten candidates appeared in an agent listing in the observed fixtures. Four were reads and six were writes. All ten declared the matching scope. None met the closed-input requirement below. The remaining observations cannot tell us which other tools a particular production agent could see. Collect a fresh view for each enrolled caller and review its policy before enabling a handler.

### Why the second check matters

We compared 38 views from 16 snapshots across seven applications, including 24 distinct view digests within their respective snapshots. The views came from local application or registration fixtures. They include separate person, agent, key and native callers. There were 78 appearances of the 47 candidates. We count each candidate once per snapshot and never merge two callers' permissions or fields.

| Necessary descriptor property | Present | What still needs verification |
|---|---:|---|
| The declared target is a required string property | 41 | Exact URN, object kind, workspace and owner selection |
| The object input rejects extra fields and excludes protocol mirrors | 30 | Actual host and handler validation |
| The tool declares object output | 10 | Field-level permission, schema, limits and redaction |
| Explicit local record scopes match the effect | 44 | Current grants and separate agent eligibility |
| All four together | 0 | Handler, hints, complete pinned export and runtime review also required |

Thirty-four candidates missed one of these properties, ten missed two and three missed three. Twenty-four lacked only the object output among those four. For those, ask the owner what a caller is actually permitted to see before proposing a response schema. A descriptor cannot prove that the owner returns only those fields. Adding an invented output shape or dropping an extension to satisfy a checker changes the contract.

See the [descriptor checks](../../../rust/sdk/src/catalog/review.rs) and [one-view reader](../../../rust/sdk/examples/review-view.rs). They inspect eligibility without opening an endpoint. Admission still requires [a reviewed catalog](../../../rust/sdk/src/catalog.rs) and a live product decision.

### A bounded read through an existing owner

We tested one proposed contact-title read over a private pipe between a Rust child process and a product's in-memory test owner. The product generated its own synthetic records, seat state and fixtures. Rust held a reviewed declaration with a single required record argument and exactly two output fields. The host supplied a fixed assignment, a synthetic credential and a bounded request. The product received the original identity and selected key. The Rust step opened no listener, issued no credentials and advertised no tools.

| Observation in one sequence | Result |
|---|---|
| Owner and enrolled agent requested the assigned record | Two exact projections |
| A staff member with an administrator claim, two cross-workspace requests and a seat paused after Rust dispatch | Four product denials |
| Alias, different selection and extra argument | Three denials before any owner call |
| Missing title and a different key on the return path | Two closed responses without a projection |
| Final state | All 11 responses carried `no-store`. Every admission permit was released. |

We repeated the sequence with both Rust compilers, both kit lines and two product revisions. Across eight runs the owner received 64 of 88 requests. Sixteen returned a projection. The other requests were denied before dispatch, denied by the owner or closed on the response check. All 88 released capacity. Repetition measures the same proposed contract under several builds.

The contact policy, handler and additional projection are test inputs. The existing product did not declare this new contract. The experiment shows how one owner could opt in. It adds zero to the current eligibility count. An actual adoption still needs product approval, a reviewed field policy and secure transport. Treat a failed or missing return check as an uncertain result. Never fetch a broader response to fill a missing field.

## What crossed the language boundary

The comparison used both the primary and launch candidates on Node 22.24.0 and 24.22.3. The product inventory is shared across the four cells. Repeating the same comparison increases runtime coverage without increasing the product count.

| Check | Observed | Limit |
|---|---|---|
| [Installed package inventory](../../../rust/checks/interfaces.py) | 57 TypeScript entry points and two Python import paths. Of 59 paths, 19 have a specific native capability, eight interoperate with a peer, 11 depend on the host and 21 stay with the existing implementation. | One path can contain many APIs. See the [crosswalk](interfaces-1.26.md) for the exact operation. |
| [Manifest comparison](../../../rust/checks/manifests.mjs) | 39 person and 30 agent fixtures accepted, 165 negative decisions and 69 principals held after key retirement per cell. All 4,512 placements agreed per cell. | Each object used two workspaces, two example identifiers and four layout depths. No production credential was used. |
| [Scope registry](../../../rust/checks/scopes.py) | 28 common names. The 438 declared person and agent scope entries used 20 common names. | Launch adds `poggle:checkpoint` and `poggle:read`. Reject an unsupported signed request in full. Never strip a scope. |
| [Direct access and service checks](../../../rust/checks/services.py) | Each run included sign-in, one commit, inspection and replay, one event, logout and four denials. It also exercised account issuance, removal and mixed-language recovery. | The fixtures use local service code and controlled transports. |
| [Gateway](../../../rust/checks/gateway.py) | A Python agent and a TypeScript caller used one Rust journal. In four successful comparison runs, eight saves produced eight outbox entries. Twelve posts included four retries. Eight publications were accepted. | Dispatch, consent and the account service remain outside the Rust writer. |
| Delivery extension | Eight tests covered the legacy and installation-bound subscription paths. Of 32 initial queued deliveries, 16 for removed registrations were suppressed. On the active subscription, 16 effects committed across 32 attempts, including recovery from eight rollbacks and eight lost responses. | The installation-bound tests also reinstalled the removed subscriber. Legacy tests left it removed. No claim about legacy reinstall follows. |

The receiving test stored outcomes in SQLite and reopened it between attempts. A missing signature, a withdrawn local grant and a different local installation left the receipt and application state unchanged. On the installation-bound path, the test lost the activation reply and checked the original binding by inspection. The vault and queue were simulated. A production subscriber still needs protected durable keys, a current installation lookup and a transaction joining inbox state to the product effect. Applying a local effect once does not guarantee a remote effect occurred once.

## Differences that changed the implementation

- The earlier synthetic issuer read the clock twice across a second boundary. It could produce a 301-second credential against a 300-second ceiling. The old issuer passed 12 of 16 boundary examples. The updated issuer passed 16 of 16. Keep the native lifetime limit. Both test timestamps now derive from the same instant.
- Early native decoding disagreed with the platform on 1,301 of 16,384 decimal inputs. The preview enables round-trip floating-point parsing and tests canonical output against independent fixtures. The same corpus now agrees throughout. This is a finite comparison. Keep money and counters in the representation mandated by the product and enforce the shared safe-integer limit.
- An early gateway invocation failed without a confirmed cause. We retained the failure separately from subsequent passing runs. In a timing comparison, 12 runs on reserved resources succeeded. Two runs under contention failed. In a separate instrumented failure at least 60,240 milliseconds elapsed before the pending step, beyond a 60-second grant window. This explains that trace. It cannot establish the cause of every earlier failure.
- A held operation must regain current authority before it may proceed after expiry. A deterministic [recovery test](../../../rust/examples/field-notes/src/tests/relay.rs) checks for a fresh owner. Include queue delay, contention and third-party latency in trial budgets. Preserve the original operation and its state while reconciling uncertainty. Never extend a grant just to finish a slow call.

## Overlapping requests and regrouping

The original gate could refuse a full cell, release the state lock and only then refund the reservation. A placement change could briefly count a third request even though the third entry had just failed. Controlled trials repeated this observation 19 times in 98,304 runs of one selected case. The revised gate refunds the charge within the same call under one lock. The same number of targeted trials on the revised build showed zero such observations.

For the broader comparison we ran six workers on one gate. They released work, tried to enter a cell, proposed two different layouts, requested a pending slot and sampled usage. Each recorded order had to respect the calls that finished before another began. The original build had one history requiring the extra cleanup step out of 46,800. All 46,800 revised histories admitted a whole-operation explanation, including 15,789 histories with overlapping calls. The installed TypeScript kits reproduced the common observations in those orders on both Node versions.

The cases cover three Rust build profiles and a fixed set of layouts and addresses. They establish neither fairness nor behavior under every possible schedule. The [admission tests](../../../rust/sdk/tests/admission.rs) include the triggering case. The private review retains the observations, legal orders and independent accounting checks.

Two clean builds with Rust 1.89.0 and 1.101.0 each completed 274 test executions across 143 named checks. These counts include repeated checks under different Cargo commands. The public API inventory was unchanged by the correction. Cross-compilation covered the backend SDK for AArch64 Linux and the placement crate for WebAssembly and bare-metal ARM. These are compile checks. Runtime tests ran on x86-64 Linux.

## Scale evidence and its boundary

Every placement uses the workspace plus the full object URN. A five-record deployment can keep a single owner and a root cell. It can later refine one prefix at a time without renaming a record. A 24-bit home is a placement hint. Compare the complete address for equality and authorization.

The [placement census](../../../rust/geometry/examples/census.rs) enumerated one billion distinct profile URNs in one synthetic workspace. Earlier runs with Rust 1.89.0 and 1.101.0 produced matching bucket counts, matching full-home histograms and the same result as the retained independent reference. These numbers describe one deterministic input family.

| Measurement | Result |
|---|---:|
| Profiles per cell at depth 12 across 4,096 cells | 242,525 to 245,818 |
| Profiles per occupied home across 16,777,216 homes | 22 to 104 |
| Profiles whose cell changed when the first prefix split | 244,247 of 1,000,000,000 |
| Profiles in the two replacement cells | 122,120 and 122,127 |
| Comparison using home modulo 4,096 then modulo 4,097 | 999,755,753 changed buckets |
| Full route, split and merge checks | 1,247,010 |

The census counted every address and checked the route sequence for all members of the changed cell plus every 997th identifier. Changing cell names does not establish how much data must move or how long migration takes. The [capacity trial](../../../rust/sdk/examples/workload-census.rs) tests a separate question. With one million profiles, 970,636 homes were occupied. A simulated minute with both busy reads and busy writes required 565 divisions before review. A second minute placed excess work on one home. The planner held it even after considering finer cuts. Budget by demand and isolate oversized records or tenants deliberately. Keep separate clocks for key placement, the active owner and the installation.

At one billion profiles the demand trial started with 4,096 cells. For one synthetic minute it required 166 splits. After those proposed splits the separate per-cell maxima were 245,000 profiles, 488,508 read units and 491,816 write units. The result was a proposal for review. A second minute concentrated enough reads on one home to exceed the 550,000-unit limit even at full depth. The planner considered 178 splits and held the change. Stop adding splits when one home alone exceeds the limit. Give the owner a separate capacity decision.

Record the actual sample interval, traffic distribution, costs, storage and replication policy, per-region bottleneck, tail latency, queue delay and restore time before authorizing a larger deployment. These tests cannot predict concurrent users, service throughput or availability. Horizontal routing cannot fix a saturated single record.

## How to reproduce and extend this review

1. Start from [the locked builds and independent fixtures](../../../rust/checks/README.md). Record the source tree, both lockfiles, build target, compiler, exact installed kit and wheel, public interfaces and selected source revisions. Review changes to the geometry contract separately from deployment decisions.
2. Check manifest digests with the installed platform. Obtain views for each caller independently. Run the same eligibility rules against the actual result. Check hidden tools and historical versions separately. A field that is unknown remains unknown.
3. Build a test-only export using reviewed policy, a product-owned schema, narrow record scopes and a handler binding. Pin the digest externally. Exercise a positive and a negative case for each actor, including owner changes between admission and access. If a reference refuses, do not promote the request by virtue of an SDK result.
4. Run the application tests, protocol checks and failure drills on the exact deployment dependencies. Compare counts, identifiers and refusal reasons without saving tokens, keys or customer payloads. Document dissenting outcomes and failed trials alongside successful ones.
5. Give the owner an explicit choice to retain the current implementation, compare without serving, or authorize a bounded pilot. Apply the [promotion and rollback conditions](operations-1.26.md#promotion-and-rollback) before accepting traffic.

Keep the private audit with the release owners. It holds revision-level comparisons, independent model results, exact fixture digests and the separate contact and delivery experiments. This page omits product records, credentials and runnable product source. An observation here applies to the audited revisions. Record any later change in a new version with its migration path.
