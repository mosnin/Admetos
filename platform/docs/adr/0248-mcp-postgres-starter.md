# 0248 Share a PostgreSQL product read across runtimes

31 December 2026. Extends [0244](0244-mcp-postgres-python.md) and [0247](0247-mcp-record-lookups.md). A product can change runtime or operate two implementations during a rollout. Both must check the same person and record, publish the same tool, and agree which tickets have been spent.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1844 | Generate one person-only read with a fixed single-use minimum. | A narrow first release needs one authorization path. Agent delegation and effects require separate review. |
| D1845 | Produce both servers from one CLI invocation. | Matching origins, app, name and wire schemas allow a rolling deployment. Both source implementations need review even if only one is enabled. |
| D1846 | Commit the listing, settings, manifest and ten source and migration hashes to one release digest. | The implementations can disagree on serialization, scope or file content. Independent verification catches drift. The pin must be protected and cannot authenticate running binaries. |
| D1847 | Assign one product database and explicit identity mappings. | A unique issuer, workspace, subject and client can name one current link. A key cannot choose an actor. Multi-application databases require a separate isolation design. |
| D1848 | Keep identity and object tables private. | An application-specific view owner performs the joins. That owner's grants and row-security context become part of the review. |
| D1849 | Give the reader execute permission on three fixed, schema-qualified functions. | Discovery needs no record. Admission needs no document. Projection must observe current authorization in the same snapshot as the payload. Each operation can detect multiplicity with at most two returned rows. |
| D1850 | Use fresh grant IDs, inactive tombstones and monotone revisions. | Deleting and restoring a permission invalidates a decision already in flight. Retaining link identities has a privacy and erasure cost. A product publisher must handle that lifecycle explicitly. |
| D1851 | Advance each affected grant once per assignment statement. | The transition table deduplicates a bulk update. Contention on a hot grant remains possible. Apply bounded administration batches and serialize conflicting changes. |
| D1852 | Require an explicit minimum role on every assignment and enforce it in both the final SQL projection and the adapter. | The database checks the current local role. Only the adapter can check the signed caller and its exact input. A compromised service remains inside the trust boundary. |
| D1853 | Keep two independent application pools and one durable primary. | A reader cannot edit the ledger. The ticket writer cannot retrieve product contents. The deployment must budget sockets for both pools and for overlap during upgrades. |
| D1854 | Serialize the claim with the primary's uniqueness constraint. | One winner may continue after commit. Lost replies and authorization drift can mean zero deliveries. A fresh ticket is required for new work. |
| D1855 | Rehearse the actual generated code with a lock barrier and independent clients. | A sequential replay cannot exhibit two admissions before the first commit. A wall-clock delay cannot prove both requests are waiting. An observed lock wait gives the test an explicit point to replace an assignment. |

## Safety argument

Let `A` be the unique admission row with workspace, actor, grant, revision, tool, record and minimum. Let `C` be an acknowledged unique durable claim for the signed ticket. Let `P` be the independently read projection. A response requires a verified request, an eligible `A`, a successful domain check, a live `C`, and a current authorized `P` matching every one of those coordinates. Each adapter checks the same closed result shape before release.

If two calls for the same ticket both release data, each observed a successful committed insert for that key. The unique index permits at most one while the row remains. The writer's row policies prevent deletion during the valid window. This rules out two successful calls given one consistent writer, durable commits, bounded clock differences, no privileged ledger rewrite and the required claim protocol. It cannot prove those properties on somebody else's database. A restored old backup or split primary invalidates the argument.

A link update locks one row and increases its revision. An assignment replacement advances that link even when all visible policy fields return to the same values. A projection after commit therefore has a different revision or no row. The guarantee is bounded by the projection snapshot. A later change cannot cancel delivery retroactively. Any additional product-specific sources of authority must obey the same revision rule.

The issued statements per accepted read are one admission, one claim and one projection, before extra product checks. This is a constant number of statements. Indexed joins, table sizes, queueing, permission fan-out and snapshot costs determine execution time. Inspect both the outer function and inner query plans before setting limits.

## Acceptance and recovery

Use the [integration guide](../specs/mcp-postgres-read.md), [test report](../testing/mcp-evidence.md#generated-postgresql-product) and [signed tests](../../packages/conformance/test/mcp-postgres-read.test.ts). If a check fails, stop admitting new work at the affected route. Preserve spent tickets, grant revisions and inactive links. Bring up a known compatible release on the same primary and rerun the comparison and isolation suite. Do not fall back to an older unguarded tool.
