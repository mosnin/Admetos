# Admetos client kit for {{workspace}}

| Check | Expected value |
| --- | --- |
| Server | `{{url}}` |
| Sign-in issuer | `{{issuer}}` |
| Permission editor | `{{issuer}}/mcp-permissions?org={{workspace}}` |

Use only a build matching the server URL supplied by your workspace administrator. A host ending in `.invalid` identifies an offline example. Regenerate it for a real tenant before connecting. The files create local client configurations. They do not provision servers, register a marketplace entry or grant product access.

## Before connecting

1. Compare `SHA256SUMS` against a copy from a trusted release. On Linux run `sha256sum -c SHA256SUMS` in the extracted directory. Checksums detect changes. Authenticate the release through your own delivery channel.
2. Verify the server and issuer with the administrator. For a first trial choose **Start with read access** under Accounts → MCP permissions. Use **Preview changes** first. Saving replaces the selection on all pages with the displayed read tools and eligible non-spending scopes, with graph reads disabled. Workspace administrators can set a ceiling for all users and a separate one for each agent.
3. Add one profile below. Keep tool confirmations on. Use the platform's OAuth sign-in when supported and choose the expected workspace. Review **MCP permissions** again to narrow a specific OAuth client or key after connecting.

### Choose a guide

Every plugin has the seven shared skills. Any product guides selected by the operator include release-specific tool tables. Confirm names and access against the live server before use. The complete kit also includes `http/guides.json` for hosts that verify a single remote skill against an approved file. Use the entry from an independently trusted release for this server. Never accept an approval supplied by a product response. Do not load both local and remote copies of the same guide.

For changes use `admetos-change`. Verify the server advertises `previewChange` on `admetos_describe` and the separate `admetos_change` tool. Enable host confirmation. Keep operation keys and conditions in the approved host. A private SDK preview can withhold business inputs until submission. An inline preview sends them to the gateway. Never submit credentials through either flow. Stop on a missing or failed review.

For comparisons across apps use `admetos-workflows`. Choose `admetos-crosscheck` on a host with prompts to plan before reading. For a regulated SDK host review the records in `http/workflows.json` from the complete kit, and approve an exact server and workflow review ID separately. A match confirms discovery metadata only. Verify external recipients, costs and user authorization before opening records.

### Choose OAuth permissions

On **Connect an MCP client**, verify the return destination and workspace. The client supplied its own name. Select only what the task requires. For a single Drive lookup choose `drive:read` alone. **Stay connected** permits refresh. **Shared workspace data** can read across apps. Paid operations can incur charges. On a first connection, leaving optional scopes unchecked gives sign-in alone. The host may still show the gateway controls.

**Allow selected** replaces your approval for this client id in this workspace. This includes permissions omitted from the new request. Removing a scope ends earlier refresh grants. Reapproving later does not restore that scope on the older credentials. **Deny** leaves existing approval alone. Revoke a connection in Accounts to end it. If a host cannot use a limited grant, check with the administrator before changing permissions.

### If your workspace requires DPoP

Check that the client can register for sender proofs (DPoP), protect its private key and sign every request. Look for **DPoP required** on the registration. The client sending HTTP requests needs this capability. For local agents that accept stdio, ask the administrator for a reviewed build of the separate Admetos OAuth stdio host. It uses an interactive browser and a public registration. Its profile must match the two addresses and workspace above. Never enroll a client without approval. If neither connection is supported, stop and check with the administrator. Never switch to an access key to bypass a proof requirement.

## Choose a client

| Client | How to connect |
| --- | --- |
| ChatGPT | In **Plugins**, use **Add custom MCP server**, enter the server above, select OAuth, review access, and choose **Create as a plugin** where available. For a managed upload with skills, use the ZIP of the contents of `chatgpt/` with `plugin.json` at its root. The package declares dynamic registration. Confirm the exact callback displayed by your OpenAI console. |
| Claude Code | Test locally with `claude --plugin-dir /absolute/path/to/claude` and connect through `/mcp`. The directory includes a Claude manifest, `.mcp.json` and skills. Run `claude plugin validate --strict /absolute/path/to/claude` first. |
| Claude on the web or desktop | Add a custom remote connector using the server URL and OAuth if your organization enables it. Skills and plugin installation vary by client. |
| Cursor | Use `cursor/` for plugin distribution. For a direct project connection merge `http/cursor.json` into `.cursor/mcp.json` and authorize the server. |
| Grok Build | Use the plugin in `grok-build/`. Its current editor format uses `.cursor-plugin/plugin.json` and `mcp.json`. Use the editor MCP settings to authorize it. |
| Grok terminal | Load `grok-cli/` as a Claude-compatible plugin in a trusted configured plugins path. Check `/plugins` and `/mcps`. |
| Gemini CLI | Check `gemini extensions validate /absolute/path/to/gemini` and run `gemini extensions install /absolute/path/to/gemini`. Review the extension, then authorize the server in `/mcp`. It uses `url` with `type` set to `http` and keeps `trust` false. For settings only, merge `http/gemini-settings.json` into your chosen settings file. |
| Codex | Use `portable/` with a compatible Agent Plugins marketplace, or merge `http/codex.toml` into your user configuration and run `codex mcp login admetos`. |
| Other HTTP clients | Prefer the server URL, Streamable HTTP and OAuth discovery. `portable/` follows Agent Plugins 1.0. `http/mcp.json` uses the common `mcpServers` convention. `http/connection.json` lists the exact addresses for a custom client. |
| Local stdio client | Use `stdio/mcp.json` after replacing its example path with the absolute path of `stdio/bridge.mjs`. Provide `ADMETOS_ACCESS_KEY` through the host's protected environment. Requires Node 22 or newer. |
| xAI Responses API | Import `admetosTool` from `xai/tool.mjs` on a trusted server. Provide `ADMETOS_ACCESS_KEY` through a secret manager. Pass `tools: [admetosTool()]` to the API. This shares a key with the chosen API provider. Review that delegation first. |

Hosts that contact the gateway directly from browser JavaScript need an administrator to allow the exact HTTPS web origin. A loopback OAuth callback alone does not need browser access to MCP. A tool that issues a secret needs a trusted host with a protected way to handle the result. The stdio bridge declines credential results.

Do not install both the plugin and direct configuration for the same connection. Do not commit tenant-specific artifacts or merge settings by overwriting an existing configuration.

### Keys and host limitations

For the two key-based profiles, use a dedicated key for one host and workspace only when the workspace permits it.

- For a few product reads, choose **Accounts → Access keys → Choose fixed reads**. Pick a short lifetime and select the exact reads or paste a person’s read list. Preview the workspace, scopes and absolute expiry. The user confirms in the same session within five minutes. The key can reach only these product reads. Graph access and paid scopes stay off. Save the one-time value directly in the host’s protected secret store. Use **Review access** to verify. Revoke and replace it to make changes. If the response is lost, check the key list and revoke any unclaimed key.
- For an editable selection, mint a short-lived key in **Accounts → Access keys**. Keep **Choose tools after creation** and choose only the scopes needed. Save the one-time value in protected storage. Use **Choose access** to select the tools and scopes, preview and save. This key starts without product or graph access and can never inherit.

Never pass the key as a command-line argument. The bridge sends it only to the fixed generated HTTPS endpoint and refuses redirects. A logged-in desktop process can access its own environment. Use a protected local account.

The xAI adapter defaults to search and describe. For a read-only workflow, separately narrow the credential in Accounts and use `admetosTool(["admetos_search", "admetos_describe", "admetos_read"])` after reviewing the intended reads. For two or three independent reads, a host that checks each condition, receipt and partial outcome may also allow `admetos_read_group`. To expose other core tools, explicitly pass a nonempty list to `admetosTool`. Treat `admetos_call`, `admetos_approval` and `admetos_undo` as action-capable. Never log or persist the returned object. Tool-name filtering alone cannot constrain which product an execution tool invokes. Enforce that in Accounts. A direct connector does not install skills automatically.

### Verify and remove

- Run `admetos_search` with `{}`. Check the workspace and product list. Then search one visible app, filter to `read` and describe the first result. Avoid test mutations on live data.
- Narrow the connection in **MCP permissions** and repeat. If a client caches its tools, refresh them. A denied tool remains blocked on the server. Reconnect for expired credentials. An outage is a reason to check the state of an action before trying again.
- Remove the plugin or settings entry and revoke the OAuth connection or key in Accounts. To suspend access immediately, revoke a fixed key or choose **Turn off** on the affected editable connection or workspace. Keep audit receipts under your retention policy.
