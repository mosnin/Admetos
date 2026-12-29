# 0200 Check a named agent rule and its workspace together

29 December 2026. See [operator instructions](../specs/mcp-permissions.md#check-an-agent-and-its-workspace), [library and CLI](../../packages/conformance/README.md#check-agent-requirements), [implementation](../../packages/conformance/src/mcp-receipts.ts) and [verification](../testing/mcp-evidence.md#agent-receipt-pairs).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1079 | Use the shared credential rule function for Accounts displays and the verifier. | Precedence must agree with the issuer. A second set-based implementation checks agreement outside the runtime. |
| D1080 | Keep one-file verification and add an exact local agent rule expectation. | The individual choice can matter later even when masked by workspace policy. Existing grouped list checks remain supported. |
| D1081 | Require a separate trusted fingerprint for each original file. | The verifier checks canonical bytes, structure, target type, agent id shape, organization equality and distinct nonces. The reviewer establishes who approved the fingerprints and when. |
| D1082 | Compare the combined credential rule by exact equality. | A stricter unplanned requirement can also break jobs. Report mismatches and seek a new review. |
| D1083 | Keep credential rules separate from enabled access. | An off selection, pause, live grant, provider check or expiry can affect access without changing the saved credential class. Documents at two revisions need never have been active together. |
| D1084 | Optionally check the complete named read list and containment in the workspace selection. | Compare product bindings, scope unions and local tool sets using indexed lookups. Grouped evidence cannot detect a swap of scopes between two tools in one app. |
| D1085 | Flag dormant credential relaxations independently of visible access. | When a selection is disabled, the apparent product and graph limits can stay identical. The CLI still rejects a weaker credential rule under `--no-expansion`. |
| D1086 | Return only revision numbers, nonidentifying policy facts and fixed failure categories. | Keep tools, commitments, workspace and agent identifiers, timestamps and local paths out of output. Review the correct target privately. |
| D1087 | Keep all browser processing on the device and discard results after another edit. | Changing an input invalidates the in-progress check. Closing the panel or clearing the form drops file references and visible details. Browser and OS memory policies still apply. |
| D1088 | Exercise saved rules through the real Accounts export and then block the agent. | A historical verification must remain stable while the issuer refuses new access. Exhaustive tests cover the finite combinations of rule classes and specified faults. |
