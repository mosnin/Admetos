# 0198 Limit a Govern run to one ticket per selected tool

29 December 2026. See [the wire format](../specs/tokens.md#agent-read-tokens), [use and failure semantics](../specs/mcp-gateway.md#one-ticket-per-selected-tool), [Accounts reservation](../../apps/accounts/src/mcp-agent-spend.ts), [migration](../../apps/accounts/migrations/0036_mcp_agent_spend.sql), [verification](../testing/mcp-evidence.md#one-time-agent-reads) and [rollout](../runbooks/mcp.md#one-ticket-rollout).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1042 | Offer one ticket per distinct tool as an explicit grant option. | A short lifetime alone allows repeated access to changing data. A fresh Govern approval can still authorize a new run. |
| D1043 | Require an exact input object for every selected name. | A copied token cannot choose which record to spend the allowance on. Each name can select one argument object, up to twelve names. |
| D1044 | Use one optional literal in the form and one signed marker in the grant and its digest. | Existing requests retain their bytes. Strict verifiers can reject a mixed deployment and the SDK checks for a downgrade or an unexpected restriction. |
| D1045 | Address the ledger with a domain-separated digest of issuer and random token id. | Changes of request id, transport, batch, gateway or ticket do not reset it. The ledger holds neither a reusable credential nor private arguments. |
| D1046 | Assign bits by full canonical name order in the signed input vector. | Per-product positions could collide across applications. Input commitments already cover the app, tool and arguments. |
| D1047 | Store one integer mask per active run that has spent a slot. | Twelve logical bits are necessary and sufficient for exact history at the limit. The index, expiry and audit still consume space. Unused tokens create no usage row. |
| D1048 | Resolve eligible slots after the ordinary authority, input and permit checks. | Listings remain free and unchanged. An available slot can never expand current authority. |
| D1049 | Recheck current principal, client, Govern authority, workspace, policy revisions and selected product rows at the write. | The observation used for signing can race a change. Comparing the observed rows costs at most three product checks and can conservatively decline an equivalent rewrite. |
| D1050 | Reserve a whole request with one primary statement. | A group needs one ordered candidate list and one snapshot of previously spent bits. Concurrent writers serialize at Accounts. |
| D1051 | Advance by one fresh bit per row and append its audit entry in the same trigger. | A failed update or missing audit entry rolls back the whole statement. The table also refuses replacement, bit removal and live deletion. |
| D1052 | Match returned rows by fresh event id and slot. | A spent read may leave a hole anywhere. SQL return order and the count of grants cannot identify which tickets are safe to sign. |
| D1053 | Resolve repeated names to the first eligible occurrence at the issuer. | The public group contract expects distinct reads. An internal duplicate cannot use the same reservation twice. |
| D1054 | Treat commit as the spending point and never issue a refund. | Cancellation, signing failure, lost acknowledgement and downstream denial can all leave a spent slot. Retrying automatically could hide uncertainty. |
| D1055 | Pair the signed agent input marker with the single-use permit at every hop. | The gateway verifies the issued ticket before forwarding. The product must check the pair and exact request before starting its handler. |
| D1056 | Reuse the product redemption store shared by replicas. | An intercepted ticket cannot dispatch twice by changing workers. Storage failure closes the read. Each product requires a durable writer. |
| D1057 | Retain usage through the original grant deadline plus sixty seconds. | A temporarily shorter policy or call deadline must never make an old slot fresh. Reclaim at most one expired row per new run and run bounded retention for quiet periods. |
| D1058 | Display the mode and one-based read position in workspace history. | Operators can distinguish one-time reservations while opaque correlation fields stay in protected audit data. |
| D1059 | Advertise the mode in both authenticated handshakes and the agent skill. | A stable tool catalog describes eligible names. It cannot promise that another concurrent call has left a ticket available. |
| D1060 | Exhaust the finite history and group space against the actual statement. | Small bounds make exact comparison practical. Independent models, concurrent requests and two local gateway replicas cover distinct parts of the guarantee. |
