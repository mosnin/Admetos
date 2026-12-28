# 0120 Verify the schema behind a release

Branch decision, 27 December 2026. Extends [the rollout procedure](../runbooks/mcp.md#database-comparison) and [the receipt migration](0117-mcp-revision-receipts.md).

An issuer can have a configured database ID while still missing the latest column, receipt trigger or index. An entry in a migration table cannot establish that its trigger definitions remain intact. The operator needs a check after applying migrations and before promoting the new code.

[ADR 0171](0171-mcp-schema-v2.md) supersedes the version 1 transfer encoding in D208 and retains byte comparison in both directions.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D207 | Replay every trusted migration file once in filename order in a fresh in-memory SQLite database per service. Include all eleven local D1 owners, including the separate Collab package. | Capture the cumulative state after alterations and trigger replacements. A release must use a trusted source revision. Additional service owners must verify their stores independently. |
| D208 | Compare the ordered ledger and exact object definitions in one read-only statement per target. Encode expected definitions as hexadecimal data. | Detect a changed trigger with the same name and a missing migration with the same final tables. Never execute a definition from an evidence file. Even a harmless DDL formatting difference can require human review. |
| D209 | Use the source fingerprint, service and a fresh plan identifier in each result. Recompile and compare every planned query before accepting results. | A stale file from another rehearsal or an accidental service swap cannot complete a new plan. A person controlling the result files could manufacture a match. Require independent target verification and trusted collection. |
| D210 | Return counts and comparisons from the target. Do not fetch business records or remote definitions. Reject failed, duplicated, malformed, mixed or missing responses and reported writes. | The report identifies the service and the failing dimension. Investigate exact differences at the target under the owner's authority. |
| D211 | Provide an isolated local Wrangler run. Keep remote collection in the deployment operator's existing change process. | A generated query exercises the database engine and CLI output shape. It cannot establish account identity, runtime availability, data integrity or backup recoverability. |

## Check and bounds

For each source database let `M` be the sequence of migration filenames and `S` the set of explicit (type, name, owning table, definition bytes) records after replay. Check the actual ledger in row ID order. Compare positions and names, allowing gaps in the numeric IDs. Compare definitions in both directions with SQLite `EXCEPT`. The expected and observed counts must also agree.

Omit auto-generated internal SQLite objects, internal D1 objects owned by that service and the migration ledger table itself. A trigger on an application table still counts even if its name uses the internal prefix. Exact comparison is conservative. The target may have additional owner-approved migrations, different SQL spelling, a different ledger layout or a non-default schema. Resolve differences in the release review. Never remove a migration, index, trigger or table just to obtain a match.

The statement reads only `sqlite_schema`, `d1_migrations` and in-memory JSON values. Its work depends on schema size and ledger length, independently of customer row counts. Each statement, plan index and individual response has a 96 KiB limit. If a product outgrows a single statement, change the versioned format and revalidate the entire set. The source fingerprint covers migration contents, binding, object definitions and service. D1 records only filenames. Matching results cannot prove which historical SQL produced them, whether a data repair ran or whether customer rows are correct.

## Evidence

- [Source replay and offline verifier](../../integrations/mcp/schema_check.py), [isolated Wrangler run](../../integrations/mcp/schema_local.py) and [metadata and file tests](../../integrations/mcp/test/schema_test.py).
- [Populated installations and rollback](../../e2e/test/mcp-migrations.test.ts), [Accounts upgrade](../../apps/accounts/test/migration.test.ts) and [local results](../testing/mcp-evidence.md#database-readiness).
