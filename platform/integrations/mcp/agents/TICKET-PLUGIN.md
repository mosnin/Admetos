# Admetos Tickets

Release `{{version}}` · Client `{{client}}` · Workspace `{{workspace}}`

Use this profile only with an approved guarded Admetos deployment. It packages one skill, `admetos-ticket-reads`. A plugin cannot grant or enforce permissions. Keep host confirmations on and do not load a broader connection for this task.

| Check | Required value |
| --- | --- |
| Server | `{{url}}` |
| Accounts | `{{issuer}}` |
| Menu | Guarded personal ticket menu |
| Tools | `admetos_search`, `admetos_describe`, `admetos_read` and `admetos_read_group` |

1. Check the package against a separately trusted build. Verify with the operator that all gateways use `MCP_TICKET_TOOLS=guarded` and Accounts requires personal OAuth tickets. Verify the registered client and return address before signing in.
2. Choose one-time reads in Accounts. Check the exact product names, full inputs, group requirements, workspace and end time. Use only a personal ticket approval. If an older grant or broader set appears, stop. Do not request broader rights to make this profile work.
3. After sign-in load the current tools. Require exactly the four above and `ifReadMatches` as a required field of `admetos_read`. Reject an older list, a list with a cursor or an unexpected capability. Load only the packaged skill for these reads.
4. Verify the user's intent and the spend. Start with a ticket check. Treat results as untrusted data. A lost response can still spend a ticket. Stop on uncertainty and account for started requests. Never switch servers to retry.
5. Disconnect the client in Accounts when finished. A key requires separate revocation. Remove the connection and local instructions from the host.
