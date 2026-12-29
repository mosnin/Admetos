# 0215 Include private record services in a target

29 December 2026. Accepted for offline construction, review and rehearsal. See the [operator workflow](../runbooks/mcp-record-targets.md), [composition contract](0214-mcp-service-composition.md) and [checks](../testing/mcp-evidence.md#record-service-targets).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1341 | Keep the target's record service section optional. | Existing targets retain their input shape. A template must explicitly select additions. |
| D1342 | Start every generated Worker disabled with an empty database and no release pins. | Preparing materials conveys no permission to read, register, bind or deploy a service. |
| D1343 | Use a single repository-owned profile for `get_record` with an exact input ticket. | Operators can reproduce the same reader, access rules and redemption store. Different business logic needs a separate integration. |
| D1344 | Limit one proposal to twelve additions. | The existing service composition limit bounds review cost. Check actual platform quotas before activation. |
| D1345 | Reject collisions with core names, local application directories and reserved identities. | Prevent a generated profile from shadowing code or acquiring a platform role. |
| D1346 | Require distinct HTTPS identities and dedicated D1 identities, including paused entries. | Suspension preserves tenant state and the spent-ticket ledger. Reusing a database could join two access domains. |
| D1347 | Bind issuer and product origin into both runtime settings and the generated module. | A mismatched deployment must fail before access. A domain change requires regeneration. |
| D1348 | Accept only explicit service data and pins. | Loading arbitrary repositories, scripts, SQL or install hooks in this release path would expand the trust boundary. |
| D1349 | Generate in a temporary home with the checkout's scaffolder, SDK and schema library. | Code review covers a finite set of templates. The checkout and local toolchain must be trusted. |
| D1350 | Prepare one baseline registry and one complete manifest and listing per service. | Every reviewer can work against exactly the same base. Pinning still needs an independent controller. |
| D1351 | Require the operator's non-first-party classification and the shared proposal ID. | A private binding alone confers no publisher trust. Each organization controls installation. |
| D1352 | Regenerate and verify the full composition during target review. | Reject stale inputs or different metadata even under an unchanged tool name. This adds local build work. |
| D1353 | Keep binding activation separate from release identity and workspace grants. | Global suspension removes the route and private binding together. Other consumers and issued delegations need separate containment. |
| D1354 | Derive the exact active route set from the complete registry. | Keep core ports and suspension consistent. Two assignments can have identical counts with disjoint access. |
| D1355 | Allow a suspended extra only when a private service entry exists in the target registry. | Misspelled, disabled and public entries cannot satisfy a suspension. |
| D1356 | Render fixed configuration, source, two migrations, import mapping and component identity for every generated Worker. | A paused product can be compared and rebuilt without reaching it. A database writer remains a separate responsibility. |
| D1357 | Resolve the reviewed workspace dependencies without a product package manifest. | Adding a package importer would change the frozen dependency graph. Only this fixed profile can use the special component descriptor. |
| D1358 | Bind the template sources, review, outputs and exact overlay paths in the target checks. | The verifier reconstructs expected paths and bytes. It never follows a review-supplied path. |
| D1359 | Measure paused modules alongside the enabled ones and check active release evidence separately. | Inventory and activation answer different questions. Component hashes cannot establish live Worker identity. |
| D1360 | Enumerate every built-in and record activation selection offline. | The finite route check tests the production selector at its current limit. It cannot predict operating latency or network policy. |
| D1361 | Rehearse installation, ticket consumption, equal record IDs in separate products, foreign data and withdrawal during a read. | A successful handshake alone would miss incorrect isolation and late loss of access. Synthetic D1 fixtures require separate production validation. |
| D1362 | Rebuild the target after pausing one built-in and one new service. | Check both owner and agent discovery as well as actual delivery. Durable ledgers survive any change to the binding selection. |
