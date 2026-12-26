# Poggle access

This is an Admetos service binding. Only the Poggle platform Worker is a caller. The default fetch handler always responds with HTTP 404. Keep workers.dev, preview URLs and invocation logging disabled.

## Responsibilities

- Register a public, PKCE-only browser client with the fixed callback at `https://poggle.admetos.si/auth/callback`. Registration runs once through Accounts. Consent is workspace-specific. OAuth state, verifier and nonce expire after ten minutes. The session handle rotates on login and expires after eight hours.
- Keep browser tokens inside the session Durable Object. Verify nonce and subject in the signed ID token and check the access token with Accounts on every resolution. The active directory role, verified user and membership version bind all operations. Switching workspaces starts a new grant. A wrong selection fails closed.
- Mint a project credential only for a current administrator in the browser. A project credential is shown once. Only its digest, limits, membership and lifecycle events are stored. Check the issuer's role and membership epoch on every use. Withdrawn memberships require a new grant. Revoke on suspected compromise.
- Accept Poggle-audience Admetos tokens only with a current installation and an explicit project assignment. Govern agents also need an active principal and the agents:act installation. Human delegation is self-only. Delegated actions always have machine authority. A general gateway token cannot replace the app token.
- Receive minute aggregates from workspace outboxes. Rebuild payloads from permitted labels and counters, partition by a pseudonymous workspace key, require an exact digest acknowledgement and retain windows for 30 days. Workspace owners and admins may inspect their own 1, 6 or 24 hour view. This is separate from the Vercel collector.

## Deployment

1. Build the workspace packages. Install using the repository lockfile. Run `pnpm typecheck`, `pnpm test` and `pnpm build` from this package.
2. Apply `migrations/0001_access.sql` only to `admetos-poggle-operations`. Apply `telemetry/0001_poggle_windows.sql` only to `admetos-telemetry-metrics`. Both scripts add dedicated tables. Never apply either to Accounts.
3. The DIRECTORY binding must point to the same database used by ACCOUNTS. This service uses only parameterized SELECT statements on it. D1 bindings are database-wide. Keep directory access here, outside the product, and require review of future directory queries. No browser or product code receives a database binding.
4. Deploy with the SQLite class migration, service and D1 bindings from wrangler.toml. Check the named RPC entrypoint, disabled public subdomain and `fetch_redirect_error`. The Worker must reject redirects on credential-bearing requests.
5. To run the cross-repository integration, build Poggle's Worker dry-run artifact and set `POGGLE_RUNTIME` to the absolute path of its `workers/platform` directory before running `pnpm test`. This test uses both dry-run bundles, Miniflare, the real local Accounts provider and test databases. It uses no production identity.
6. Roll back code with a previous Worker version and keep both databases and the Durable Object namespace. Decline incompatible writes before deploying an older protocol. Do not drop a table or session namespace as a rollback step.

Grant audit and proof retention are distinct from aggregate retention. A workspace's activity setting applies to operational checkpoint and preference events only. Expired or revoked grant metadata is retained for audit. Directory access, retention approval and production sign-in are operational controls that need ongoing review.
