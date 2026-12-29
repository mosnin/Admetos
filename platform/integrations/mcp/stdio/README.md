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

## Compare visible tools

Use the **standard** build and its existing registration. This is a terminal command for the person operating the connection. It never runs as part of the MCP session. Keep the files on a trusted machine in a private folder outside source control. The comparison can reveal sensitive product and tool names.

1. Review `profile.json`, including both addresses, the client, workspace, callback and requested scopes. Compute the SHA-256 of the exact reviewed bytes. On Linux use `sha256sum /absolute/path/reader/profile.json`. Store the approved fingerprint separately with the prefix `sha256:`. Keep it fixed for both runs.
2. Run the command below with an absolute private path and the approved value. Omit `--out` for counts only. Add `--effect read` to both commands for a narrower inspection. The other choices are `write`, `destructive` and `external`.
3. Sign in. For a capture, verify the reported `digest` against the exact bytes of `inventory.json`. Review the file before recording that fingerprint independently. Change the desired permission in Accounts.
4. Sign in as the same person using the same profile. Compare with the original file and its approved fingerprint. Add a fresh `--out` directory if you need the changed names.

```sh
node admetos-stdio.mjs inventory --browser \
  --profile /absolute/path/reader/profile.json --expect-profile "$APPROVED_PROFILE" \
  --out /private/first

node admetos-stdio.mjs inventory --browser \
  --profile /absolute/path/reader/profile.json --expect-profile "$APPROVED_PROFILE" \
  --baseline /private/first/inventory.json --expect-baseline "$APPROVED_INVENTORY" \
  --out /private/second --check
```

The standard output is one JSON summary. It includes counts for each effect, transferred host response bytes, window count and any addition, removal and changed-effect counts. With `--out`, the new directory contains `inventory.json` and, for a comparison, `changes.json`. Check `digest` and `changesDigest` before relying on saved files. The changes contain both observation digests and the previous and current effect for each changed name. A null value indicates absence. Keep the files and their digests private. On POSIX use a directory with mode 0700 and regular files with mode 0600. Avoid symlinks, hard links and user-writable parent directories shared with others. Check Windows permissions yourself.

| Status | Meaning |
| --- | --- |
| 0 | Complete result. With `--check` the names and effects matched. |
| 2 | A complete comparison with `--check` found at least one difference. Review the result. |
| 1 | The operation failed. Discard any partial files. Check Accounts before retrying. |

`--check` requires a baseline. A profile or filter change requires a new capture. The adapter waits up to 90 seconds for inventory after sign-in, then closes the session and requests revocation of any refresh token. This leaves the client registration and any continuing consent in Accounts. The command withholds the report on a gateway failure, interrupted walk or missing revocation confirmation. Existing directories and prior files are never overwritten.

This reports visible names and declared effects. A permission, provider link or route can change visibility. Identical results do not guarantee identical permissions, tool definitions, prices or accepted inputs. A filtered report can show a changed effect as a removal. Use an unfiltered comparison to see both effects. No change is applied by this command.

## Operational limits

Each session that contacts the gateway uses a fresh non-exportable signing key and a fresh authorization. Starting two sessions with the same profile in parallel can cause a port conflict. Finish sign-in on one before starting another. There is no credential file, shell command from the agent, access-key fallback or automatic replay. A process able to control the desktop, launch environment or agent can operate on the user's behalf. Run only on a trusted device. The profile controls requests, and the server enforces actual authority. Keep private tool output out of process logs.

The adapter supports up to eight active calls, 1 MiB per request and 5 MiB per response. A cancellation stops waiting locally. An operation may still have run. Keep its operation key and check status before any further write. This transport refuses the opt-in for newly issued product credentials. A sign-in failure ends this process. A 401, expiry or uncertain refresh needs a fresh interactive connection. Check the previous operation first.

The desktop launcher paths are `/usr/bin/xdg-open` on Linux, `/usr/bin/open` on macOS and the system URL handler on Windows. A headless host should use a supported HTTP connection or manage its own OAuth callback with the SDK. Never bypass a workspace proof requirement with a bearer token.
