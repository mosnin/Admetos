# PostgreSQL read starter

One signed-in person can read the title of one assigned record. Both implementations require a fixed, single-use read ticket. No records, grants, accounts or network routes are created by the generator.

## Check the candidate locally

Use the matching reviewed Admetos npm packages, Node 22.13 or later and Python 3.11 or later with the reviewed `admetos_mcp` wheel (0.9.0rc9 or a compatible successor). Resolve dependencies in your controlled build system and verify lockfiles. The Python service also needs a compatible asyncpg pool. The local comparison needs no server.

```sh
npm test
npm run mcp:export -- review-1
python -I -B check.py review-1
admetos-conformance --mcp review-1/admetos.app.json --listing review-1/tools-list.json
```

Inspect the configuration, manifest, wire listing and all ten source and migration hashes in `postgres-review.json`. Commit an approved digest to a separate, protected deployment configuration after independent review. Do not populate the production value from a runtime call to `review`. Publish immutable artifacts and verify them before import. The digest is a consistency check. It does not authenticate the package author, dependencies, deployed SQL or service identity.

## Adapt the product

Replace the example table and views in `02-product.sql` with current product joins. Verify organization, active actor, issuer, membership version, subject, client, owner, lifecycle and per-record policy in one authoritative database. Use deterministic equality and tenant-qualified constraints. This starter uses globally unique record IDs. A tenant-local ID requires revising the target key, foreign keys, views and isolation tests together.

Keep `active_links` free of record contents. `assigned_records` proves the current assignment and its minimum role. `projected_records` repeats that authorization in the same snapshot as the narrow JSON object. Select explicit public fields. Include changes to external access, teams and product state in the same revision discipline as link and assignment changes. Apply this to withdrawal followed by restoration too.

## Provision a disposable database first

1. Start with an isolated database, explicit role membership and no untrusted schema creation. Use a distinct, non-login read owner without superuser or bypass privileges. Grant it only the required source columns and temporary permission to create the private schema. Review any row-level policies for that identity.
2. Apply `01-links.sql`, `02-product.sql` and `03-api.sql` together in one transaction under that owner. Revoke temporary creation privileges. Inspect every function, fixed search path and privilege before granting access. No untrusted role may create in the private schema.
3. Apply `04-tickets.sql` under a separate ledger owner, or verify the existing migration byte for byte. Review `05-grants.sql` with your database administrator. Use two distinct non-owner login roles with no additional memberships, inherited grants, superuser or row-security bypass. The reader executes the three named functions. Only the ticket writer uses the ledger. Deny access from public database APIs.
4. Populate synthetic grants only in a test database. Use a separately managed publisher for real links. Start inactive. Insert one explicit assignment per link and record, always choosing its minimum role. There is no implicit role. Delete and insert to replace a permission. Deactivate old grants and keep tombstones. Reader and ticket roles must never publish grants.
5. Run the PostgreSQL integration suite in the Admetos checkout, then repeat with the deployed product joins and both application roles. Check selective plans under realistic volume, concurrent claims, scope and tenant mismatches, lost acknowledgements and withdrawal during redemption. An uncertain reply requires a fresh ticket.

## Mount one implementation or a mixed fleet

Pass two bounded pools on the same primary with autocommit statements, deadlines and authenticated transport. Configure a trusted key resolver for the pinned issuer. Mount on the exact HTTPS product route in `service.json` behind request limits. Never use a caller-selected database or key endpoint.

- Node uses `await service({ expected, reader, tickets, jwks })` in `product.mjs`. Supply distinct pg-compatible pools. Mount the returned `fetch`.
- Python uses `service(expected=pin, reader=reader, tickets=tickets, keys=load_keys)` from the package's `product` module. Supply asyncpg pools with default codecs. Mount the returned ASGI application.

Keep database credentials, identifiers, query parameters, request bodies and product data out of logs. Monitor aggregate refusals, acquisition time, pool saturation, ledger age, query plans and revocation lag. Keep the route disabled until the actual product joins and current membership publisher have passed review. To withdraw access, disable the installation and revoke grants. Retain the spent-ticket ledger across restarts and rollback.
