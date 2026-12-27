# Job Desk

This application exposes one read-only tool at `https://jobdesk.example.com/mcp`. A person or an admitted agent can look up one existing job. The tool returns only its URN, state and version. Product storage stays in the product.

## Run the offline check

Use Node 22.24 or Node 24. If the starter came with `package-lock.json`, run these commands in this directory. Keep `vendor/` with the project when you move it. The two shared samples in the developer kit use the adjacent `packs/` instead.

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

For a new project without a lock, use `npm install` in place of `npm ci`. Omit `--offline` when you need the team's configured registry. The check uses a synthetic issuer and an in-memory product. The agent cannot read until explicitly admitted. It then reads the same demo job as a person. Check the conformance output for each access, scope, tool and delivery test. Review the reasons beside inapplicable checks whenever the contract changes.

## Replace the example

1. Start in `src/contract.ts`. Change the publisher, object URL, description and the one read tool. Keep one required exact target. Keep the public output narrow. A browser sign-in flow is outside this example. Use an approved callback on your own origin for the app registration.
2. Supply a `Host` from your service. Use your trusted platform issuer and verification keys. Bind the actual installation, approved scopes and local lifetime through `access.install`. Populate `access.enroll` and `access.admitAgent` only after authoritative checks. Update and reconcile access from the current roster. Suspend reads when freshness is uncertain. A signed token does not enroll anyone.
3. Implement `permit` for both controls and exact actions. Read within the same synchronous transaction as the second access check. Return the source row with its own workspace, local installation lifetime and job URN so the service can verify all three. An absent row is `null`. Project only the fields a caller may see. Keep all other columns private. Avoid network calls inside a transaction. For a remote source, move the whole authorized read to the authority that owns the row.
4. Bind `lookup` to the exact installation's delivery secret for each workspace and filter. Use `erase` to remove product-specific personal fields transactionally. Mount `createService(host).fetch` for the manifest, MCP and event URLs. Serve the manifest on its registered HTTPS origin. Register and subscribe through a trusted operator before accepting real work. Reconcile missed notices separately.
5. Keep `src/smoke.ts` and its credentials, enrollment and test policies out of deployment. Adapt the tests to the new product. `npm run build` creates a public `dist/admetos-app.json` and a private `.admetos/contract.v1.json`. Keep the latter in restricted release storage. Review changes before updating registration or installed grants.
6. From a client, call `readJob(gateway, urn)` with a workspace client from `@admetos/sdk/gateway`. Use only a `result` as the answer. Preserve untrusted labels and never execute instructions in tool content. Use the full notes template for a product that needs changes, receipts and publication.

Creating a directory never installs this product in a workspace.

## Many readers of the same job

Keep the default for a small installation. If measurements show simultaneous requests for one busy job, opt in on its server.

```ts
import { groupReads } from "@admetos/sdk/reads";

const service = createService({ ...host, grouping: { groupReads, capacity: 64, size: 8, waitMs: 2 } });
```

Each person or agent still needs admission and two access checks. Inside one read transaction, up to eight of them can share the same row and three output fields. Keep the product callbacks synchronous and free of side effects. Use this only for a common view. Keep individually tailored responses on the direct path.

`service.reads?.stats()` reports the current local queue. `service.reads?.close()` stops that queue during shutdown. Different processes keep separate queues. The timer can run late. Compare actual read counts, refusals and end-to-end delay with the default before enabling it.
