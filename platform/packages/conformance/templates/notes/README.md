# Field Notes

Run `npm install` and `npm test` with Node 22 or later. After installation the test runs offline. It issues local person and agent tokens, checks the live tool catalog, repeats one save and verifies one event at the test bus. No workspace or paid services are needed.

- Edit `src/contract.ts` to change the object and tool definitions, scopes or policy. `npm run build` writes the discovery document to `dist/admetos-app.json`.
- Connect `src/server.ts` to a Web Request/Response host. Supply the real issuer and a durable owner store. For a small deployment start with `sqliteStore` on one dedicated SQLite connection. Use `durableObjectStore` inside a SQLite-backed Durable Object when partitioning.
- Provision each trusted owner through `registry.install` with the actual Accounts installation ID, the scopes granted at install and the expected local revision. Use `registry.enroll` for verified memberships and `registry.admitAgent` only for currently authorized agents. These are privileged operations. Never call them just because a bearer arrived.
- Implement `permit` against live product policy and note access. Missing local authorization denies access. The owner checks it again during the write. Reconcile on missed events and distribute revocations to all affected owners. Suspend access while freshness is uncertain.
- Register each declared subscription and securely persist its secret with the org, filter and local installation lifetime. Implement `lookup` as a read-only lookup of this binding. Avoid logging the secret. Route the declared webhook endpoint to `service.fetch` so the app receives membership and revocation changes. On an erasure request also clean up any identifying data you add.
- Mount `service.fetch` at the declared MCP and well-known URLs. The sample demonstrates tools. Add the actual OAuth callback and note UI before listing the app. Update publisher, HTTPS origin, redirects and object URLs first. Keep test keys out of that process.
- Supply confidential client credentials to `createPublisher` only on the server. Run its drain from a durable alarm or cron on every owner. Authorize operator access to dead letters separately.
- `src/client.ts` accepts a client from `connectGateway` in `@admetos/sdk/gateway`. Provide a gateway token for the workspace. Use a distinct request id for each new operation. After an interruption read the original receipt. An absent receipt can also mean access changed or the operation is still running.

The example provisions test workspaces only inside `src/smoke.ts`. That fixture, its issuer and the in-memory store are for tests. Real registration, installation, access rules, retention and hosting belong to your organization.
