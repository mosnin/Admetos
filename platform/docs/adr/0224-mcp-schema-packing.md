# 0224 Bounded metadata queries for growing databases

29 December 2026. Accepted for [schema verification](../runbooks/mcp.md#database-comparison).

Accounts through 0042 produced a 108,849 byte version 2 query. The release limit is 98,304 bytes. Splitting a live comparison into unrelated requests would let the ledger and schema describe different releases. We keep one query per database and keep the full byte comparison in [ADR 0171](0171-mcp-schema-v2.md).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1485 | Version the [plan](../../integrations/mcp/schema_check.py) as `admetos.mcp.schema/v3`. | Bind all results to a new version and fresh plan. No new table or live migration. |
| D1486 | Keep a single metadata SELECT per database under 96 KiB. | One snapshot checks every explicit definition and the position of every ledger entry. Databases are still observed independently. |
| D1487 | Use the direct JSON representation whenever it fits. | Smaller services pay no dictionary expansion cost. |
| D1488 | Reserve the tilde in escaped ASCII JSON before tokenizing. | A literal tilde becomes its JSON Unicode escape. No source marker can be mistaken for a substitute, even after an escaped backslash. |
| D1489 | Choose disjoint whole tokens and at most 64 different two-byte codes. | Savings are additive. A more general compression algorithm might shrink the query further at greater decoding and review cost. |
| D1490 | Rank by exact net bytes and test serialized overhead at every prefix length. | Select the fewest expansion steps that fit for this tokenizer and format. Break equal scores by token text for reproducibility. |
| D1491 | Expand smaller payload increases first with a bounded recursive CTE. | This minimizes cumulative intermediate payload bytes for the chosen words. Never substitute a word into another word. |
| D1492 | Decode before JSON extraction. Retain upper-case hexadecimal byte comparison in both directions. | The SQL text is data. Differences in whitespace, identifiers and trigger bodies remain visible. |
| D1493 | Report statement size and expansion count in each service summary. | An operator can monitor the cost and reproduce it from the trusted source. A plan that still exceeds the bound cannot be collected. |
| D1494 | Keep the query-only source self-check, no-write result checks and exact recompilation on verification. | Representation changes cannot authorize SQL supplied by a target or turn a partial report into evidence. |
| D1495 | Check all symbol codes, escaping, a finite exhaustive sizing problem and the eleven local D1 targets. | These tests exercise the actual SQL interpreter. They do not authorize a target or prove cross-database consistency. |

## Bound and objective

The [encoder](../../integrations/mcp/schema_check.py) splits the escaped source into non-overlapping tokens. For a token of length `w` occurring `n` times, replacing every occurrence saves `n(w−2)` payload bytes. Charge the length of its separately JSON-encoded string and one comma. The first comma correction, SQL wrapper and decimal step counts are the same for all dictionaries of a given size. SQL delimiters have already been escaped, so encoding the dictionary adds no further delimiter cost.

At a fixed cardinality, exchanging a selected token for a higher net gain can only shorten the query. The largest gains therefore give a shortest query within this dictionary family. The first feasible cardinality minimizes replacement passes. For that set, swapping adjacent expansions of sizes `a > b` lowers cumulative intermediate bytes by `a−b`. No claim follows about absolute execution time or optimality across other encodings.

The decoder never executes a definition. The reserved marker occurs only at the start of a two-byte code. No expanded token contains the marker. Replacing the complete table in any order recovers the exact escaped JSON. A source replay checks this against SQLite before any query is emitted.

[Measurements and reproduction](../testing/mcp-evidence.md#schema-query-version-3)
