# Field Notes

Use Node 22 or later. Run `npm install --offline --ignore-scripts --no-audit --no-fund` with the complete local developer kit or `npm install` with registry access. Run `npm test` offline. It issues local person and agent tokens, checks the live tool catalog, repeats one save and verifies one event at the test bus. No workspace or paid services are needed.

Run `npm run dev` to use a local read-only agent. Type `/schema get`, copy the printed example read, or use `/help`. Exit with `/quit`. A fresh `npm run dev -- --edit` enables local saves. Use the same request id for a replay and a fresh id for a new edit. Every process has a new test workspace and loses its contents on exit.

An MCP client can start `node` with the absolute path to `dev.mjs` and `--stdio` after `npm run build`. Add `--edit` only for a writable test session. Append `--modern` for a client trying MCP 2026-07-28. Both modes support handshake clients. Keep stdout for MCP. Never point this fixture at a live service. Keep the test issuer, synthetic enrollment and sample permissions in `src/local.ts` out of your deployment. The client may send its transcript to a model provider. Use synthetic data only.

Run `npm run demo:agent` on Node 22.24 or 24 for a stopped setup after a descriptor change, a reviewed edit, a blocked change of intent, a lost reply and recovery from a reopened SQLite caller log. The second edit waits for a simulated workspace approval and a separate `resumeNoteEdit` decision. The test transport in `agent-demo.mjs` substitutes for the workspace gateway. It has no live credentials or deployment authority. A real host must use the workspace gateway for access, policy, approvals and token exchange.

Run `npm run demo:worker` for a task counter in SQLite. After a local commit, a simulated interruption loses the acknowledgement. The worker reopens the file and recognizes a duplicate. The example also withdraws a local grant. It uses an offline fixture for Events.

`src/worker.ts` adds the exact task completion filter to a separate variant of the manifest. Review it before registration. The ordinary build leaves this filter out. In a real service, request a position once, review its identity and initial log position, and call `approvePosition` with the current grant and effective filters on a trusted owner. Open the worker against that store and call `run` from your scheduler. Stop and update the local policy on installation or filter changes. Keep app rows and inbox markers together across any move. Review retention and access before serving counts. The fixture uses a dedicated store for the projection.

Run `npm run demo:graph` to use a task title from another app in a reviewed note proposal. An offline gateway fixture and a recording bus exercise the SDK. The signed-in agent, linked application, outbox and model host run locally. The note body stays with the app. The event contains a fixed public title and the link to the task.

`src/graph.ts` defines a **separate** manifest and service for this exercise. It requests `events:read` for agents. The regular build emits only the original private app's manifest. Never deploy the fixture. The example assumes a dedicated store, a trusted host that keeps grants current, and a workspace-public task. Before using a projection, review every event subscriber, the public visibility of both identifiers and the relationship. Follow the version and rollout rules for record views. Switching existing subjects to this mode changes how subsequent events are accepted.

Run `npm run test:ranges` on Node 22.13+ or 24 to separate two notes that share one placement coordinate. A person and an agent write in different workspaces. The example compares two plans, performs a separate offline subdivision and reopens from the parent decision. It checks the original receipts, refuses an unapproved agent, adds a new note and drains the three events using a local bus. A second offline review reunites both writers in a fresh file. It checks both retirement decisions, refuses cached writers and replays all three receipts.

The optional `npm run test:owners` exercise uses SQLite on Node 22.13+ or 24. A person and an agent create five notes in one temporary database and move them to two. The test recovers all five receipts, retires four prepared receipts, verifies stale writes are rejected and publishes all five queued notifications. Keep this disposable fixture separate from your service. Only dedicated record stores with reviewed access projections qualify for that maintenance procedure. Webhook inboxes and custom rows need separate storage.

- Edit `src/contract.ts` to change the object and tool definitions, scopes or policy. `npm run build` writes the discovery document to `dist/admetos-app.json`.
- Connect `src/server.ts` to a Web Request/Response host. Supply the real issuer and a durable owner store. For a small deployment start with `sqliteStore` on one dedicated SQLite connection. Use `durableObjectStore` inside a SQLite-backed Durable Object when partitioning.
- Provision each trusted owner through `registry.install` with the actual Accounts installation ID, the scopes granted at install and the expected local revision. Use `registry.enroll` for verified memberships and `registry.admitAgent` only for currently authorized agents. These are privileged operations. Never call them just because a bearer arrived.
- Implement `permit` against live product policy and note access. Missing local authorization denies access. The owner checks it again during the write. Reconcile on missed events and distribute revocations to all affected owners. Suspend access while freshness is uncertain.
- Register each declared subscription and securely persist its secret with the org, filter and local installation lifetime. Implement `lookup` as a read-only lookup of this binding. Avoid logging the secret. Route the declared webhook endpoint to `service.fetch` so the app receives membership and revocation changes. On an erasure request also clean up any identifying data you add.
- Mount `service.fetch` at the declared MCP and well-known URLs. The sample demonstrates tools. Add the actual OAuth callback and note UI before listing the app. Update publisher, HTTPS origin, redirects and object URLs first. Keep test keys out of that process.
- Supply confidential client credentials to `createPublisher` only on the server. Run its drain from a durable alarm or cron on every owner. Authorize operator access to dead letters separately.
- `src/client.ts` accepts a client from `connectGateway` in `@admetos/sdk/gateway`. Provide a gateway token for the workspace. Use a distinct request id for each new operation. After an interruption read the original receipt. An absent receipt can also mean access changed or the operation is still running.

For a known product, use `@admetos/sdk/discovery` on the default gateway connection to describe one tool or check an explicit list. For example, `requireCatalogMatch(client, notes, ["get", "save"])` requires a match on one downstream page. Run it with `await` before depending on the result. Stop on error. A successful comparison can use cached information. Keep authorizing each action separately.

## Reviewing a build

`npm run build` also writes `.admetos/contract.v1.json`. Keep this unfiltered catalog private. Protect a copy of each accepted build and compare it with the next candidate using `npx --no-install admetos-conformance --compare ../reviewed-v1.json .admetos/contract.v1.json`. The exit codes are 0 for identical declarations, 1 for any change and 2 for invalid comparisons. Exercise the real clients and handlers too. See `architecture/versions.md` in the kit for policy pins and rollback checks.

If several processes share an MCP concurrency limit, `createService` accepts an `admission` gate. Share one instance across requests. Check `architecture/fleet.md` before a rolling change. Give any private `createRecordOwner` a separately budgeted gate. Keep independent limits for webhooks and background work.

## Running a private owner

For a routed deployment, use `routeApp` at ingress and `createRecordOwner` in `src/owner.ts` inside each private record actor. Bind `owns` to the actual actor ID and the expected name on the trusted namespace. Supply a live installation projection, local access policy, `registry.directory` checking the correct private membership owner and a publisher with server credentials. A service binding alone does not grant note access. The public webhook terminates at the lifecycle service. Reconcile withdrawals, erasure and grant expiry at all affected owners.

Give the actor one durable timer and the same store for all requests. In a SQLite-backed Durable Object use `durableObjectStore(state.storage)` and `timer: state.storage`. Construct once, return the owner's `fetch` result, and await its `alarm()` from the runtime's alarm handler. It checks erasure and sends up to four events per invocation. It keeps receipts by default. Restrict `redrive` and `repair` to authorized operations. Run repair after transferring an owner and on detected delivery loss. Implement independent alerts for an exhausted runtime retry budget. Never share the timer with another scheduler.

For `createService` in a single actor, pass an optional `alarms` from `ownerAlarms` for the same app and store. This covers authenticated saves and verified webhook delivery. Wire the runtime handler to `alarms.wake` around one bounded page of publication and erasure. Use `alarms.protect` for other producers, including private redrives. With a separate durable host scheduler, omit this setting. See `architecture/operations.md` in the kit for recovery and retention.

## Preparing one change

Set `prepare: true` on a trusted `get` call for a unique `operationKey`. Keep this key, caller, note and version together for one reviewed intent. The optional `retainPreparedForMs` host setting schedules only prepared receipts. A private, explicit `retireReceipts` pass deletes eligible evidence. Keep ordinary requests and default receipts indefinitely unless performing authorized erasure. Never reset record versions or remove tombstones. After retirement a missing receipt is still inconclusive. Check `architecture/protocol.md` and `architecture/operations.md` in the developer kit before enabling this irreversible step. The starter agent wrapper blocks new key requests inside a reviewed turn.

## Caller and agent boundaries

Use `saveNote` with a private durable caller store and a principal and workspace derived from the same verified session as the gateway token. Keep the request id stable across an interrupted save. `recoverNote` checks the original stored intention without sending the change again. Preserve pending approvals and uncertain outcomes for an authorized person to resolve.

`src/agent.ts` exports `openNoteTurn`. The trusted server supplies the approved edit, credential provider, caller store, workspace and agent identity. It allows one read and one exact proposed save within a bounded turn. Changed arguments, a different note or a change in principal cannot expand that decision. The gateway and product still enforce their own rules. Give a model only the reviewed action interface. Keep the host, credentials, operation keys and approval controls private.

`resumeNoteEdit` belongs in the trusted host. Recover the exact edit, private caller store and authenticated agent. Supply a fresh decision on the held operation. The SDK checks the app's receipt first. If a continuation was claimed, use `recoverNote` for observation after any interruption. Never clear the claim or give the model a handle. Older caller rows without the original expiry can be observed only.

`openNoteModel` lets a model propose text without giving it the selected record, version, operation key or gateway client. The host offers `get` first and `save` after a successful read. Only send the descriptors and reviewed transcript to a provider. Return the whole list of decoded calls to that step's `respond`. Preserve its required `step` argument. Only a `read` result contains a message for the model. The host checks the proposed text, handles every write outcome privately and closes the turn. Run `npm run demo:agent` for a local provider fixture.

Schedule repeated `registry.eraseReceipts` passes after erasure, including for any separate caller log. Maintain your own profile, domain, backup and event retention procedures.

Only the local exercises provision test workspaces. Their issuers and in-memory stores are for tests. Real registration, installation, access rules, retention and hosting belong to your organization.
