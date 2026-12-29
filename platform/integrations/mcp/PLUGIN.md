# Admetos

Release `{{version}}` · Client profile `{{client}}` · Tool surface `{{surface}}` · Workspace `{{workspace}}`

Use this plugin to find the workspace apps you can reach, inspect a tool before running it, and follow relationships between records. An approved action can change data, spend money or contact someone. Keep confirmations enabled.

The configured MCP server is `{{url}}`. Verify that URL and sign in with OAuth at `{{issuer}}`. Review **MCP permissions** in Accounts and start with read access. Ask the agent to list the products it can see. It should call `admetos_search` with an empty object. Check the workspace before requesting changes.

Read the packaged skills for setup, discovery, context, comparisons, operations and recovery.{{products}} Each guide describes a release. Check current access and the live schema every time. When supported, ask the agent to compare the connection and tool again before each read. It should request `includeReadGuards` for ordinary reads or `includeReadBudget` for limited connections. A budget check needs version 3 and `fits: true`. For seven to twelve independent ticketed reads on a supporting host, use `ticketReads` alone. Require version 4 with `complete` and `fits` both true. Keep the full set and require `requireAllTickets: true` for each group. Neither check reserves tickets. For `budget.requiredGroup` use the complete approved set with `admetos_read_group` and `requireAllTickets: true` or stop. Keep the `ifReadMatches` conditions and stop on a mismatch. Never paste credentials into conversations. For a lost response, check the product's current state before repeating an action. Remove the plugin and revoke its connection in Accounts to disconnect it.

[Admetos](https://admetos.si) · [Privacy](https://admetos.si/legal/privacy) · [Terms](https://admetos.si/legal/terms)
