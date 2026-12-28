# Admetos application SDK

**Architecture v1.25 · SDK preview 0.10.0-rc.1 · 28 December 2026**

**Live-v6 review.** This source line starts at `4f5607e`. It retains its Poggle scopes, workspace audit type and Accounts migration history. Build and review its own package set. The research and retained measurements describe the primary development line. In particular, [the product catalog comparison](verification.md) includes Candor on that line. The launch workspace has four of those products. Its local tests run against the products here.

Read the [security and migration guide](assurance.md) before installing a kit, upgrading a service or reviewing an outside app. It covers credential boundaries, separate caller views and the evidence needed for a pilot.

An app owns a product decision, its records and its tools. Admetos supplies the workspace, identities, installation, gateway, policy, shared object names and event bus. A person and an authorized agent can use the same tool. Each uses their own identity and permissions.

**Start with [Job Desk](first-read.md)** for one tool on existing product data. A person or an enrolled agent asks about one job. Check the product's current permission, read the exact record and return its state and version. **Use [Field Notes](quickstart.md)** for a new application. This installable example defines three typed tools, uses a test issuer, handles an interrupted save and checks delivery across restarts. `npm run demo:web` signs in two browsers and ends their access. `npm run demo:agent` exercises a model proposal, trusted review, a separate workspace approval and recovery after a lost reply. `npm run demo:graph` uses a task from another app to draft a note. `npm run demo:worker` counts task completions across interrupted deliveries. `npm run demo:webhook` sets up a signed receiver and recovers a lost activation reply. `npm run demo:inbox` recovers a received message after a lost acknowledgment. `npm run test:owners` exercises a two-file split, optional receipt retirement and a transfer to a new workspace. `npm run test:ranges` separates two workspaces at the same home, then reunites the writers and checks all receipts. Use `npm run dev` to try calls interactively. The same contract runs through the real in-process Accounts, MCP and Events services. The starter uses a shared notebook to make ownership, concurrency and recovery visible.

| If you need to… | Open |
|---|---|
| Create an app with your own id, review the files or automate a build | [Create a project](project.md) · [Creator JSON Schema](project.v1.schema.json) |
| Expose a single read on an existing product | [Start with one read](first-read.md) · [Group simultaneous reads](reads.md) |
| Compare a hand-written server with an SDK build | [Review an existing server](adoption.md) |
| Give a model one field from a verified record | [Bound an agent read](residents.md) |
| Build an app, connect an agent or generate another project | [Quickstart](quickstart.md) · [Try a local agent](local.md) · [Kit instructions](kit.md) |
| Price a report or resolve a lost agent charge | [Check the exact receipt](meter.md) |
| Attach a photo, resume a transfer or serve a reviewed version | [Use the app's Drive space](attachments.md) |
| Sign people in, authorize a form or handle Accounts logout | [Sign in on the web](web.md) |
| Call selected tools from Python or check a lost reply across languages | [Python agent](python.md) · [Python surface](python-api.json) |
| Register a signed receiver or recover a lost setup reply | [Set up a webhook](registration.md) |
| Route an event, keep its place and replay it safely | [Select webhook subscribers](webhooks.md) |
| Process events with a durable worker or migrate from a webhook | [Run a pull worker](consumers.md) · [Verify delivery](pull-checks.md) |
| Check an approval, continue a held edit or recover the result | [Continue a held change](approvals.md) |
| Connect records across products or use a task title in an agent proposal | [Share a record](shared.md) · [Check Graph reads](graph-checks.md) |
| Take product data to a new workspace | [Move product records](portability.md) · [Reproduce the file checks](range-checks.md) |
| Find an installed tool or check a reviewed agent workflow | [Workspace discovery](discovery.md) |
| Implement the protocol in another runtime | [Application protocol](protocol.md) · [MCP revisions](mcp.md) · [API inventory](api.json) |
| Decide where to check a person or an agent | [Place membership checks](directory.md) |
| Size a deployment or change its grouping | [Geometry and capacity](geometry.md) · [Gate demand](demand.md) · [Two layouts](gate-pair.md) · [Capacity over time](history.md) · [Fleet budgets](fleet.md) · [Ordered ranges](ranges.md) · [Physical owners](owners.md) · [Return to fewer writers](contraction.md) |
| Divide a writer between two independent destinations | [Move a writer](transfer.md) · [Check the costs and recovery](transfer-checks.md) |
| Check an uncertain save or plan a pilot | [Measure a running app](metrics.md) · [Operations](operations.md) |
| Understand what was reused and why | [Research and design decisions](research.md) · [ADR 0079](../../adr/0079-application-sdk.md) · [Gateway continuity decision](../../adr/0080-gateway-approval-continuity.md) |
| Challenge the scale and reliability claims | [Experiments](experiments.md) · [Verification and limitations](verification.md) · [Reproduce placement](range-checks.md) |
| Compare application builds, plan a rollback or ship another version | [Compatibility and history](versions.md) |

## The path of a save

```text
Person or agent             Accounts                App operator
    │                          │                      │
    │ workspace credential     │ registration, grant, │ enrollment
    ▼                          ▼                      ▼
Gateway ── policy ──► app ingress ── one address ──► record owner
    │                verify bearer                  verify again
    │                validate input                 check live access
    │                limit concurrency              in a transaction
    │                                                      │
    │                                       ┌──────────────┼──────────────┐
    │                                       ▼              ▼              ▼
    │                                    version       receipt         outbox
    ◄────────────── structured result or uncertainty ───────┘              │
    │                                                                       ▼
    └── after a lost reply, read the original receipt              Events → consumers
```

1. A trusted operator registers a manifest. A workspace admin installs the app. The product provisions effective access and subscription secrets. The app never enrolls a caller solely because a token arrived.
2. The caller records an intention under the **full** workspace, subject, principal kind, principal id and operation key. One process can claim the first send in a shared log. Others can check the result.
3. The gateway validates its own credential and applies the existing Admetos policy and approval rules. It exchanges for an app-specific credential. The receiving service authenticates that credential independently, validates the same declaration and consults current product policy.
4. The product can serve the call locally or use `routeApp` to invoke one private owner. A duplicate is authorized again. A new change checks its expected version, optional conditional tag and current grant within one synchronous transaction.
5. A record version, evidence of that exact change and any queued event commit together. The immediate reply can still be lost. An authenticated receipt read can recover that evidence. A missing receipt leaves the outcome open.
6. A scheduled publisher drains the outbox using its own installation grant. The bus can deliver a notification more than once. A receiver validates the authenticated delivery and commits its local reduction and duplicate marker together. A named worker acknowledges the lease only after the commit.

## The unit of scale

Choose the smallest record that needs a single order. A profile, invoice, note or conversation is often a good boundary. Every operation on the same workspace and record reaches the same **home**, one of 16,777,216 logical coordinates. Full keys keep colliding records distinct. **Cells** group homes for load control. A five-person deployment can share one store and one group. A larger deployment can refine busy groups while leaving the home calculation and durable keys unchanged.

The compiled SDK placed **one billion synthetic profiles** in a single workspace across 4,096 groups. The busiest group held 245,818, about 0.69% over the mean. Three SDK runs on two Node versions agreed with an independent implementation. A weighted case needed 1,394 extra splits under its chosen ceiling. A joint review based on 4,096 range reports met both a profile ceiling and an activity ceiling in 6,501 groups.

We put that entire busiest group in one local SQLite writer and [moved its records](transfer-checks.md) to two independent files. After a pre-copy, changing one profile in 64 required resending 3,841 profiles. Each new writer still had to verify all its data, and the source retired permanently before either child could serve.

A second census assigned a billion distinct synthetic workspace labels, one per profile. Under the [example gate limits](demand.md), total work fits 1,000 gates while the busiest cell needs 1,009. The [membership comparison](directory.md) measures a different cost. A well-balanced writer can still need a remote permission check on nearly every read.

When two versions use different prefix groups, [place work during a rollout](gate-pair.md) checks both at once. A three-request example shows why four slots may still be insufficient. A second, billion-unit example shows when a single spare gate helps.

Prefix groups stop at one home. A private [ordered partition](ranges.md) can distinguish exact records there. In the same census, an operator with 4,096 positions could cap the busiest at 244,141 records. A separate test used the 104 records at the fullest home to exercise seven real SQLite subdivisions, preserving every receipt across the move. [The evidence](verification.md) separates this address census from local SQLite performance, service capacity and production assumptions.

Keep limits on a different boundary. A workspace counter stays with one authority even after the records it protects split across many writers. The local [pressure comparison](verification.md) followed repeated and new keys through a full table, with an independent check of a million decisions. A quota bounds admission. A wallet or a durable receipt still needs its own record of what happened.

A record that stays busy on its own needs a product decision. For a common job status, [one capture](reads.md) can serve independently admitted people and agents. In a controlled burst of 128 calls for one job the server loaded four rows. It still made 256 permission decisions. With distinct jobs it saved no loads. A change to a single ordered record still goes to one writer.

## What ships

The three npm packages and the Python caller share one preview version. JavaScript and TypeScript consumers can install their packed ESM builds outside this repository. An app chooses the imports it needs.

| Package or SDK import | Product-facing responsibility |
|---|---|
| `admetos_agent` in Python | Typed agent client generated from a private release, host review, one terminal submission and a read-only recovery path |
| `@admetos/contracts` | Shared types, runtime validators, manifest, scopes, actor and event schemas, tool policy, layout and receipts |
| `@admetos/sdk/ratelimit` | One [shared decision](protocol.md) for a person or agent and the workspace. Review [capacity and restart](operations.md) before scaling. |
| `@admetos/sdk/meter` | Installed backend usage, reservations, partial captures and separate receipt inspection |
| `@admetos/sdk/attachments` | Backend uploads and version-checked streaming in one installed product's Drive space |
| `@admetos/sdk/reads` | Optional grouping at a single product owner for a common, read-only result |
| `@admetos/sdk/app` | `defineApp`, inferred handlers, discovery, `serveApp`, `routeApp`, principal verification and typed refusals |
| `@admetos/sdk/mcp` | Optional tools profile of MCP 2026-07-28. Shared wire names live in `@admetos/contracts/mcp-wire`. |
| `@admetos/sdk/gateway` | Workspace discovery, typed and dynamic calls, approvals, outcome and trace handling |
| `@admetos/sdk/graph` | `workspaceGraph` for exact cards, bounded agent briefs and relationship pages carrying an untrusted source label |
| `@admetos/sdk/http` | `readUtf8` for a strict stream and byte ceiling, shared `AdmetosError` and private fetch settings |
| `@admetos/sdk/discovery` | Browse installed products, search within one app, describe one tool or compare a selected set against a local contract |
| `@admetos/sdk/agent` | `openAgentTurn` for a bounded host and `openModelTurn` for selected model inputs and outputs. Both require a verified agent and host review. An optional read binding checks correspondence before returning data. `resumeAgentChange` is a separate host method for an already held edit. |
| `@admetos/sdk/web` | Short person sessions, current installation and membership checks, same-origin form changes and Accounts logout |
| `@admetos/sdk/signin` | Confidential web authorization code flow, PKCE, browser binding and token verification |
| `@admetos/sdk/lifecycle` | Installation lifetimes, bounded installation observations, optional partitioned membership, independent [private queries](directory.md), explicit enrollment and verified withdrawal |
| `@admetos/sdk/geometry` · `/capacity` | Fixed home, changeable prefix groups, local admission and offline refinement advice |
| `@admetos/sdk/metrics` | Separate responses from live reservations, compare private pressure by prefix and produce a bounded OTLP collection |
| `@admetos/sdk/fleet` | Size a fresh batch, check assignments across two cuts, review rolling peaks, plan a handoff, bind and retire a local gate |
| `@admetos/sdk/ranges` | Exact-key routing within homes, ordered load reviews, growth under movement limits and local pressure |
| `@admetos/sdk/range-pages` | Optional Node maintenance index for a dense, immutable weight source |
| `@admetos/sdk/owners` | Dedicated SQLite writers, guarded transactions, on-host splits, costed sibling joins and recovery from the original files |
| `@admetos/sdk/writer-transfer` · `@admetos/contracts/writer-transfer` | Private Node adapter and portable message rules for a split across separate files |
| `@admetos/sdk/archive` | Offline transfer of current values and deletions, independent approval and observation before activation |
| `@admetos/sdk/layouts` | Joint capacity review, costs over time, private layout history and forward-only changes |
| `@admetos/sdk/storage` · `/records` | Transaction port, in-memory fixture, SQLite adapters, versions, complete record views, receipts, `commitLog`, prepared keys and bounded retirement |
| `@admetos/sdk/subscriptions` | Host-only preparation, key retention, exact activation, status, retirement and single-key lookup |
| `@admetos/sdk/outbox` · `/inbox` | Durable publish attempts, dead letters, authenticated webhooks and paged log reads |
| `@admetos/sdk/consumers` | Named positions, leased pull, atomic reductions shared with webhooks, explicit settlements and replay |
| `@admetos/sdk/alarms` | One alarm per active owner, guarded saves, signed deliveries, bounded maintenance and repair after transfer |
| Existing SDK entry points | Auth, events, agents, cards, connections, messaging, objects, realtime, safety, tracing, rate limits and other platform clients |
| `@admetos/conformance` | `admetos-create`, `admetos-conformance`, mock issuer, test bus and executable rules |
| `@admetos/conformance/stdio` | Mount one synthetic agent for terminal or MCP testing with a fresh, disposable workspace |
| `@admetos/conformance/review` | Capture a private build, compare agent and policy changes and check requests and replies in both deployment directions |

## What an application still owns

- **Product policy.** Check the current member or agent, team, workspace, installation, record and tool on every use. React to revocation and suspend service on uncertain freshness. A policy decision id, route digest or receipt is never a credential.
- **Hosting.** Provide durable storage, one writer per record, private owner bindings, authenticated grant distribution, scheduled drains, data lifecycle, backup, restore, observability and an incident owner.
- **Domain work.** Supply UI, OAuth session storage if used, product-specific projections, externally visible operations and compensation. Multi-record transfers, card charges and external sends require their own protocols.
- **Capacity.** Set actual budgets from workload measurements. Validate the full dependency path, regional loss, cost and operational headroom in the intended deployment. No live billion-user service was provisioned or tested.

This preview introduces no new public identity provider, policy engine, registry or hosted service. The versioned record, routing and observation contracts are proposed for pilot use. The existing platform specs continue to govern their respective services.
