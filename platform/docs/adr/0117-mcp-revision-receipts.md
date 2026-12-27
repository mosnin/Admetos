# 0117 Verify a saved MCP permission revision

Branch decision, 27 December 2026. Extends [0080](0080-mcp-authority.md), [0095](0095-mcp-portability.md) and [0100](0100-mcp-client-admission.md).

Two custom selections can have the same mode, number of tools and end time yet allow different actions. Reviewers need to match an approved change file to a specific committed revision. A log of selectors, tool lists and callback details would expose private settings to every audit reader and retain them after deletion.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D192 | Let an authorized editor download the current saved setting for one target as a canonical JSON file, including choices on other pages. | One request can capture the complete reviewed state even if an installation is no longer visible. Keep files private. Download before replacing the selection. |
| D193 | Bind the workspace ID, selector tuple, revision, update time, fresh random nonce and parsed setting into the SHA-256 fingerprint. Store the nonce only with the current row and in the file. | Low-entropy settings can repeat. Someone with only the log cannot calculate a fingerprint from a guess about a saved tool list. The file deliberately contains IDs. |
| D194 | Commit the marker with the selection in the existing conditional write. Record the new and previous available fingerprints through the audit triggers. | A failed audit rolls back the edit. A legacy writer or initial key block has no matching marker. An editor must never reuse a receipt for a different revision. Audit readers can relate adjacent changes. |
| D195 | Use a separate, rate-limited, same-origin POST. Resolve a verified session and the live editor target again, compare the requested revision and fingerprint, recompute from storage and record the export before returning bytes. | No bearer, preview, submitted boundary or older revision can provide file contents. The download requires an additional audit append. Subsequent revocation cannot recall a copy. |
| D196 | Page settings events in database sequence order with a partial index. Include both permission and client rule changes. Record receipt exports separately. | A key can produce many events between two edits. A bounded page of relevant settings lets a manager check revisions without traversing unrelated traffic. The index grows only with settings changes. |

## What the recipient can establish

Compute SHA-256 on the file as received and compare it with the independent **MCP settings** entry. This checks exact byte equality against that Accounts record under the usual hash and database trust assumptions. The record is an observation of a saved setting at one time. A product can refuse the action. Other permission layers, current tokens, teams, client registration, grants and record access can all change. Inspect the content and verify the ticket, actor, workspace, revision and current effective access separately.

There is no issuer signature on the file. A copy and a digest supplied together cannot establish independent provenance. The digest cannot protect against an operator able to rewrite the trusted database or issue new files from a compromised deployment. Keep any required independent write-once records under operator control. Retention of downloaded files follows the receiving organization's data policy. The server keeps no new history of full selections. Older and automatically created revisions have no retroactive receipts.

## Evidence

- [Private record and conditional save](../../apps/accounts/src/mcp-boundaries.ts), [schema upgrade](../../apps/accounts/migrations/0025_mcp_revision_receipts.sql) and [audit query](../../apps/accounts/src/audit.ts).
- [Access, privacy, concurrency and audit failures](../../apps/accounts/test/mcp-receipts.test.ts), [migration from populated tables](../../apps/accounts/test/migration.test.ts), [script-free download](../../e2e/test/mcp-permissions-browser.test.ts) and [Worker bundles with local D1](../../e2e/test/mcp-workers.test.ts).
- [How to compare the file](../specs/mcp-permissions.md#verify-a-saved-revision).
