# Admetos OAuth for local MCP hosts

Use this optional program when a trusted desktop agent supports stdio and you want a proof-bound OAuth connection. It needs Node.js 22 or later, a local browser, permission to open a temporary loopback listener and a host startup timeout long enough for interactive sign-in. The release includes all JavaScript dependencies.

| Verify before use | Address fixed in this build |
| --- | --- |
| Gateway | `{{gateway}}` |
| Accounts | `{{issuer}}` |

Confirm both addresses with your administrator. Check the release digest against a trusted copy. On Linux, `sha256sum -c SHA256SUMS` also verifies the extracted files. Keep the directory in its permanent location. Run `node admetos-stdio.mjs --help` to see the configured addresses and optional permissions without contacting the network.

## Register once

Choose an existing workspace slug and a new directory in a private location. Registration contacts the issuer and creates a public OAuth client record. It grants no access. This example requests the ability to read Drive after the person signs in.

```sh
node admetos-stdio.mjs register --out ./reader --workspace acme --scope drive:read
```

Repeat `--scope` for each needed permission. Sign-in includes `openid`. Add `--scope offline_access` only if you need renewal during the running session. Without it the connection stops when the access token expires. Add `--surface all` if the agent needs individually named tools.

Registration creates two local files. `profile.json` holds a public client ID, loopback return address, workspace, server addresses and requested permissions. `mcp.json` contains absolute paths for this installation. Neither contains credentials. Keep both outside repositories and restrict them to your account. Use a regular file for the profile. The host refuses symbolic links on systems that support no-follow opens. On Unix, use mode 0600 for the profile and 0700 for the directory. On Windows, check the directory access control list. A failed registration may leave an empty directory. Inspect it before trying again. Do not overwrite a working profile.

## Connect

1. Compare the generated paths, addresses, workspace and permissions with your intent. Merge the `admetos` entry from `mcp.json` into the host's stdio server settings. Preserve other entries. Give sign-in up to ten minutes if the host permits.
2. The first request that needs the gateway opens the system browser. A disposable `server/discover` probe only reads the local protocol declaration. It cannot establish whether a gateway or workspace is available. The program uses the desktop's browser launcher on Linux, macOS or Windows. It binds only `127.0.0.1` on the registered port. If the port is occupied, stop and check for another running copy. Never change the callback by hand or copy a code into chat.
3. Confirm the Accounts address, workspace, return address and DPoP requirement. Choose the minimum permissions. Approving a new selection replaces this registration's earlier consent for this person and workspace. Close the return tab after the message. The loopback listener closes before the program exchanges the code.
4. Complete the workspace registration review and individual selection in Accounts where required. Keep host confirmations on. Use `admetos_search` for a first check. A missing app may reflect an installation, deployment, client rule, user grant or product permission.
5. Stop the stdio process through your agent. A normal shutdown attempts to revoke the current refresh credential. To remove all access, revoke the connection in Accounts and remove the agent configuration. Explicitly revoke consent after a crash, unexpected shutdown or failed revocation.

## Operational limits

Each session that contacts the gateway uses a fresh non-exportable signing key and a fresh authorization. Starting two sessions with the same profile in parallel can cause a port conflict. Finish sign-in on one before starting another. There is no credential file, shell command from the agent, access-key fallback or automatic replay. A process able to control the desktop, launch environment or agent can operate on the user's behalf. Run only on a trusted device. The profile controls requests, and the server enforces actual authority. Keep private tool output out of process logs.

The adapter supports up to eight active calls, 1 MiB per request and 5 MiB per response. A cancellation stops waiting locally. An operation may still have run. Keep its operation key and check status before any further write. This transport refuses the opt-in for newly issued product credentials. A sign-in failure ends this process. A 401, expiry or uncertain refresh needs a fresh interactive connection. Check the previous operation first.

The desktop launcher paths are `/usr/bin/xdg-open` on Linux, `/usr/bin/open` on macOS and the system URL handler on Windows. A headless host should use a supported HTTP connection or manage its own OAuth callback with the SDK. Never bypass a workspace proof requirement with a bearer token.
