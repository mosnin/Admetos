# Admetos Tickets for {{workspace}}

Use these clients for explicit, guarded personal ticket reads. They are configured for `{{url}}` and the Accounts issuer `{{issuer}}`. Check both addresses privately with your operator.

## Deployment checks

Use an isolated host configuration for this task. Verify the package against an independent release and keep tool confirmations enabled. Install only the client you need. The profile uses the `admetos-tickets` server name to distinguish it from a full connection. Do not connect the host to both during this task.

- Confirm `MCP_TICKET_TOOLS=guarded` on every serving gateway. Require one ticket per tool for personal OAuth and, if keys are admitted, for personal keys in Accounts. Block unused credential classes. Retain workspace policy, installation and per-record checks.
- Sign in to the correct workspace. Check the registration, return address and approved proof mode. Choose one-time reads for the intended tools and exact inputs. Confirm the deadline, identity and any whole-group requirement. Stop if the client cannot use the approved sign-in or proof mode.
- Reload the authenticated menu. Require precisely `admetos_search`, `admetos_describe`, `admetos_read` and `admetos_read_group` in one page. Check that the single read requires `ifReadMatches`. Use the packaged `admetos-ticket-reads` skill. A host setting or plugin label alone cannot enforce these rules.
- Check the ticket budget and conditions privately. A read can reveal sensitive data. A missing reply can still spend the ticket. Never automatically repeat it. After the task disconnect OAuth or revoke the key in Accounts and remove the local configuration.

## Choose one client

| Host | Installation |
| --- | --- |
| ChatGPT | Use the separate `chatgpt` plugin ZIP in an approved upload workflow or add the exact server with OAuth as a custom MCP connection. Check the redirect and active workspace. |
| Claude Code | Check `claude plugin validate --strict --profile directory /absolute/path/to/claude`. Test with `claude --plugin-dir /absolute/path/to/claude`. |
| Claude web or desktop | Use a custom remote connector with the exact server and OAuth. Review the skill separately if the client cannot load the plugin. |
| Cursor or Grok Build | Load the extracted `cursor` or `grok-build` plugin in a trusted location. Check the editor's MCP settings. |
| Grok Terminal | Use the `grok-cli` Claude-compatible directory. Confirm the plugin and MCP server in the terminal. |
| Gemini CLI | Run `gemini extensions validate /absolute/path/to/gemini` before `gemini extensions install /absolute/path/to/gemini`. Retain tool confirmations and the included tool list. |
| Agent Plugins 1.0 | Use `portable` with a compatible local plugin loader. |
| Codex or other HTTP hosts | Review and merge the appropriate `http` settings without changing other servers. Use Streamable HTTP and OAuth. See `http/guides.json` for the one release entry. |
| Desktop with OAuth | Ask your operator for the separately built Admetos Tickets desktop executable. Verify its launcher and profile pin. A private read list can limit it to exact named requests. |
| Local stdio with a key | Edit the example path in `stdio/mcp.json` to the absolute location of `stdio/bridge.mjs` and use Node 22 or later. Load `tools/list` before making a call. |
| xAI Responses | Import `admetosTool` from `xai/tool.mjs` on a trusted server. Search and describe are the default. Explicitly include the required read wrappers only after approval. Do not log the returned object. |

Only the included key bridge and xAI use a personal per-tool key through the host's protected `ADMETOS_ACCESS_KEY` secret. Never put it in chat, a command line, browser storage or configuration files. The stdio bridge requires a matching live tool list and rejects unguarded calls locally. A metadata mismatch stops the connection. It supports the pinned Markdown guide. Use an approved direct HTTP client for the optional search display. Other clients rely on the deployed menu and Accounts. Verify them on the target host before real use.
