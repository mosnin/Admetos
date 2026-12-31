# Admetos MCP client packages

Build the clients on a trusted workstation with Node.js 22 or later. The generator uses built-in modules and local files. It makes no network calls. It reads no token or client secret. The optional ZIP step needs Python 3.9 or later.

## Try discovery before deployment

For internal training on an approved host, use the separate [offline practice server](practice/README.md) and [practice skill](practice/SKILL.md). It offers `admetos_practice_search` and `admetos_practice_describe` over stdio without an account. It contains the full first-party sample catalog and performs no product operations. Keep it separate from the live packages below.

## Choose access at sign-in

Review the issuer, workspace and callback before approving an OAuth client. Use [only the necessary permissions](../../docs/specs/mcp-permissions.md#choose-oauth-permissions). For a Drive lookup with known arguments, consider [one-time OAuth reads](../../docs/specs/mcp-permissions.md#choose-one-time-oauth-reads). Each reviewed tool has one ticket across sign-ins and refreshes. If using ordinary consent, select `drive:read` alone. **Stay connected** permits refresh. **Shared workspace data** is independent of product selection. A replacement applies to the same client id, person and workspace across devices. Removing a scope closes prior refresh grants. Check the actual host with the selected scopes and verify that a fresh grant cannot restore a withdrawn permission on an older credential.

If a workspace [requires DPoP](../../docs/specs/mcp-permissions.md#require-oauth-sender-proofs), verify the specific host and version support proof-bound registration, sign-in, refresh and per-request signatures. Neither a plugin nor a server URL supplies those capabilities. Do not use the key-only bridge or API example to work around this requirement. A custom host can use the [interactive SDK](../../packages/sdk/README.md#interactive-oauth) or [SDK signer](../../packages/sdk/README.md#proof-bound-oauth).

For an approved key-only host, [create a fixed read key](../../docs/specs/mcp-permissions.md#create-a-fixed-read-key) in Accounts. The offline read list works at creation. The user reviews each tool, the per-app scopes and the expiry before the key exists. The issuer limits it to these reads with graph off and a maximum of 30 days. Plan a short lifetime, independent secret storage and revocation. See [Keys and host limitations](INSTALL.md#keys-and-host-limitations) for the xAI API and portable bridge.

## Desktop OAuth over stdio

For a trusted desktop client that accepts stdio, build the [standalone OAuth host](stdio/README.md) from `platform`. Use an empty destination name. The builder needs the frozen workspace dependencies. The output needs only Node.js 22 or later and a desktop browser. Verify the two addresses before sharing the reviewed build with a user.

```sh
pnpm mcp:stdio --out /tmp/admetos-host \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid
node /tmp/admetos-host/admetos-stdio.mjs --help
```

The addresses above are offline examples. Rebuild with the target's canonical HTTPS gateway, including any mount, and an HTTPS issuer origin. The build and help commands stay offline. Registration creates an issuer record. Serving opens a fresh browser sign-in for the first gateway request. Neither the ordinary plugin ZIPs nor the access-key bridge contain this executable. Local protocol discovery makes no network request and proves no permissions. Confirm the first authenticated request explicitly.

### Guarded desktop OAuth

Use this separate executable for proof-bound personal tickets on a trusted desktop. Build from `platform` with the frozen dependencies and approved HTTPS addresses. These examples are offline placeholders.

```sh
pnpm mcp:stdio --profile ticketed --out /tmp/admetos-ticket-host \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid
(cd /tmp/admetos-ticket-host && sha256sum -c SHA256SUMS)
node /tmp/admetos-ticket-host/admetos-stdio.mjs --help
```

The sign-in executable uses a fresh proof key, one interactive authorization per process, a loopback return address and no refresh token. It requires a signed one-time read grant, a fresh guarded tool menu and the single release-pinned guide. It cannot switch to a personal key. Review the [desktop instructions](stdio/TICKETS.md) before registration. Registration changes Accounts.

Choose one registration mode. A private `--reads /absolute/path/reads.txt` accepts the personal list from the offline builder. The host derives the required scopes and limits every named request to that list. It also blocks open-ended discovery. Alternatively repeat `--scope` for the approved read scopes and let Accounts govern all available names. In both modes the user chooses the actual tools, arguments and deadline in Accounts. Review the private `profile.json` and the matching SHA-256 supplied through `--expect-profile` in the generated `mcp.json`. Keep the launcher in protected local settings.

The build's `--profile ticketed` selects a distinct executable role. The generated runtime command's `--profile /absolute/path/profile.json` points to one enrolled client. The executable checks the role in that file. Use a dedicated registration. Signing in again can retain the original approved names, arguments, deadline and remaining tickets.

Run `pnpm mcp:verify:ticket-desktop` for the [desktop checks](../../docs/testing/mcp-evidence.md#desktop-ticket-authorization). The [host SDK](../../packages/sdk/README.md#require-one-time-oauth-reads) can also require a verified ticket grant.

## Build an offline toolkit

From the `platform` folder with the frozen workspace install, generate one private HTML file. Select the canonical gateway and issuer for the target environment. The page fixes both addresses at build time. Without flags it uses the source defaults.

```sh
pnpm mcp:console --out /tmp/admetos-toolkit.html \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid
```

The sample uses deliberately unreachable domains. With the same release, frozen toolchain and addresses, build twice into new files and compare their exact bytes. The builder orders embedded assets by path after concurrent reads. Distribute a build obtained from a trusted operator, verify its checksum independently, and compare the server and sign-in issuer with the approved deployment before installing anything. Open as a local file in an up-to-date browser with scripting and Web Crypto available. A restrictive preview, sandbox or enterprise browser policy can block local HTML or downloads. Use the command line below on a trusted workstation when that happens.

- **Client packages** asks for a slug, a host and the tool list. Use [Personal tickets](#personal-ticket-clients) for a dedicated guarded connection. Select a single host for its root-level ZIP, or **Complete kit** for the full directory including HTTP, stdio and xAI examples, checksums and instructions. A ZIP depends on compression and packaging. Compare extracted bytes when comparing different packers.
- **Product tools** filters the generated inventory by name, scope, application, effect and principal. It shows declared access. Only the signed-in Accounts permission editor changes live access.
- **Verify a saved receipt** in Product tools checks one file against a separate fingerprint. For a new fixed key, use the original list, exact grant limit and any private argument JSON to verify the approval. [Understand the difference between exact and grouped checks](../../docs/specs/mcp-permissions.md#check-one-receipt).
- **Agent and workspace rules** in that panel checks two saved levels and the required credential class. Optionally check the [agent read list against both selections](../../docs/specs/mcp-permissions.md#check-an-agent-and-its-workspace).
- **Compare two saved revisions** in Product tools verifies two private receipt files against separate audit fingerprints. It [reports potential changes across all pages](../../docs/specs/mcp-permissions.md#compare-two-saved-revisions) without uploading files.
- **Restrict a fixed key to exact arguments** in the read list builder prepares private JSON for a person with up to 12 selected reads. Replace each placeholder with a complete object. The builder keeps it out of downloaded lists. Follow [the review steps](../../docs/specs/mcp-permissions.md#restrict-the-read-arguments).
- **Prepare a read list** in Product tools separates member, admin, owner and agent choices. Expand the other tools to see which actions share the required scopes. The [source inventory](inventory.json) comes from the reviewed manifests. The file to copy contains the person or agent kind, chosen tool names and exact scopes. It cannot assign a role. A user can [preview that selection in Accounts](../../docs/specs/mcp-permissions.md#prepare-a-read-list). Saving there replaces the whole connection selection and switches off graph access.
- **Check this list after setup** provides one block of arguments per inspection. Use each with `admetos_search` after verifying the workspace, identity and conditional-read support. The [check procedure](../../docs/specs/mcp-permissions.md#check-a-read-list-after-setup) covers the current metadata. For one-time tickets or a shared key budget, choose [Check tickets and compare](../../docs/specs/mcp-permissions.md#check-remaining-read-tickets). Stop at the first difference and keep the comparisons private.
- **App onboarding** opens a local application manifest or [worksheet](../../docs/adr/0091-mcp-worksheets.md). Try the Notes example first. Select a tool, check its minimum scopes, principals and allowed workspace roles for people, then record the answer. Save a private draft before closing the tab. Match the original and supply a combined tools/list result to check and export the candidate. For an unversioned product without existing tool access, open **Check a read-only pilot** after recording the first eligible read. Select individual reads and a separate listing that contains exactly those tools. The [pilot guide](../../docs/specs/mcp-product-guide.md#start-with-a-read-only-pilot) explains the restrictions. Neither action registers an app.
- **Compare two product manifests** appears before opening a worksheet in App onboarding. Supply each UTF-8 JSON manifest and its independently reviewed worksheet `source` value. Check the app and agent scope changes separately, then search the tool changes by name, effect or field. The [CLI and browser](../../packages/conformance/README.md#compare-source-revisions-before-adoption) produce the same private report. Closing the comparison or navigating away clears its contents. **Start fresh worksheet** opens the verified later manifest and carries no earlier answers forward.
- **Read ticket requirement** applies to every selected pilot read. The local console starts with single use and exact arguments. A protected pilot needs a shared redemption store, compatible builds and restricted credentials. The [product guide](../../docs/specs/mcp-product-guide.md#require-read-tickets) explains the choices. Changing this setting invalidates the prior local candidate and guide.
- **Prepare a product skill** appears under a checked listing in App onboarding. Fill in a [workflow template](../../docs/specs/mcp-product-guide.md#prepare-a-candidate) for that candidate, open it locally and read the complete Markdown before saving the file and record. To review someone else's copy, provide the original inputs, an independent review ID and the file. A draft never enters the downloadable client profiles.
- **Decisions** searches the entire [engineering map](../../docs/mcp.md#decision-map), including the reasons behind the choices. Enter a topic or exact number like `D21`, optionally filter by area, then use **Next** or the page selector. Each page shows up to 24 entries. Later decisions can revise earlier choices. **Release checks** offers a temporary checklist, [offline health checks](../../docs/runbooks/mcp-health.md) for NDJSON logs and the local reference timings. It cannot attest to a server, sign an approval or record deployment evidence.

Switching sections clears the private argument draft, receipt inputs, and manifest comparison files and results. Clicking a link to a different section invalidates pending comparisons immediately. History navigation also clears those fields. Unsaved worksheet edits and tool selections stay available in the open tab. Close the toolkit when you finish. Keep downloaded files and clipboard contents private.

The [offline builder](console/build.mjs) embeds the reviewed assets, the existing Admetos interface corner renderer, JSZip, the offline schema checks and license notices. Content policy disallows network connections and pins the script and style hashes. Nothing is persisted in browser storage. Downloaded client files include the workspace address. Product candidates preserve the full source document, including private extension fields. Keep downloads in a trusted location. [The test](test/console.test.mjs) checks every generated client and both surfaces against the same [generator](render.mjs) used by the CLI. The browser test uses an in-memory document in an offline Chromium context.

## Generate a release

From `platform/integrations/mcp`, create a bundle for a single workspace. The following example intentionally uses reserved, unreachable domains. Replace the workspace, base and issuer with the values from your deployment record. Choose **new** output directories.

```sh
node build.mjs --workspace sandbox \
  --base https://mcp.admetos.invalid \
  --issuer https://accounts.admetos.invalid \
  --surface core \
  --out /tmp/admetos-sandbox
python3 pack.py /tmp/admetos-sandbox /tmp/admetos-sandbox-zips
(cd /tmp/admetos-sandbox && sha256sum -c SHA256SUMS)
(cd /tmp/admetos-sandbox-zips && sha256sum -c SHA256SUMS)
node --test test/kit.test.mjs
```

Use a lowercase, 2–40 character workspace slug. The base can have an approved path such as `https://admetos.si/mcp/workspaces`. Omit the workspace suffix from that base. The defaults are `https://mcp.admetos.org` and `https://accounts.admetos.org`. Confirm the public service address in Accounts before using either default. The generator does not establish that a particular address is deployed or belongs to you.

An administrator can require [reviewed OAuth registrations](../../docs/specs/mcp-permissions.md#review-which-clients-can-connect) for a workspace and separately block keys, specialist sessions or agents. Check the connection in Accounts after sign-in. A client may remain authenticated with no eligible product tools. Never switch to a key to bypass client review.

For ordinary stdio or xAI, keep **Choose tools after creation** when creating the key. Save the value in secure storage and use **Choose access** to [select its tools](../../docs/specs/mcp-permissions.md#give-one-key-its-own-selection).

For a read-only installation, first narrow the actual grant in Accounts. In a host with a positive filter, offer only `admetos_search`, `admetos_describe` and `admetos_read`. If the last is missing, verify the release with the service owner. Enable [`admetos_read_group`](../../docs/specs/mcp-gateway.md#run-a-guarded-read-group) separately for a host that understands partial results and per-read source labels. Never switch a refused read to the action interface.

Choose `core` for twelve tools and progressive discovery. Choose `all` for a host that needs individual product names in its tool picker. Both use the same permissions. A product-specific connection still needs a restriction in [Accounts](../../docs/specs/mcp-permissions.md). Never send prospectively broad OAuth grants or a secret inside a plugin to preconfigure access.

The generated `README.md` contains [installation instructions](INSTALL.md) with resolved workspace addresses. `inventory.json` records the endpoint, issuer, protected-resource metadata URL, version and files. Each ZIP starts at the plugin root, including hidden manifest paths. Archive creation checks for changes, added files, symlinks and missing contents. SHA-256 detects drift against a trusted digest. Sign and distribute release hashes using your organization's existing release channel. Tenant names and intended hosts can themselves be sensitive.

## Personal ticket clients

Use this package for a [guarded personal connection](../../docs/specs/mcp-permissions.md#use-a-guarded-personal-connection). It contains one [ticket skill](agents/admetos-ticket-reads/SKILL.md) and uses the core workspace address. Its distinct name, `admetos-tickets`, helps separate host settings. The package itself grants no access.

**Before connecting**, have the operator [deploy the guarded menu](../../docs/runbooks/mcp.md#guarded-menu-rollout) consistently. For a dedicated installation require `requireOAuthTickets` in Accounts and, if personal access keys are enabled, `requireKeyTickets`. Disable unused credential classes. Check existing approvals, clients, registrations, the sign-in return address and proof requirements. A general credential can still expose a wider menu on the same URL. Never reuse an ordinary credential to work around a refusal.

In the offline builder choose **Personal tickets**. This clears any product and private guides, including an outstanding file check. Alternatively, run the following in `platform/integrations/mcp` with new private directories. The example domains cannot serve a live connection.

```sh
node build.mjs --profile ticketed --surface core --workspace sandbox \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid \
  --out /tmp/ticket-client
python3 -B pack.py /tmp/ticket-client /tmp/ticket-zips --kit
python3 -B verify.py /tmp/ticket-zips/admetos-tickets-chatgpt-0.6.0.zip \
  --client chatgpt --profile ticketed --surface core --workspace sandbox \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid
```

Select `chatgpt`, `claude`, `cursor`, `grok-build`, `grok-cli`, `gemini`, `portable` or `kit` consistently in the filename and verifier. Use a known-good source and values obtained independently of the archive. The default verifier expects a standard package. Product and private guide flags and the expanded surface are rejected for personal tickets. Omit `--profile` or specify `standard` for an ordinary installation.

1. Follow the [client installation table](agents/TICKET-INSTALL.md) shipped in the complete kit. ChatGPT uses its dedicated Read manifest and OAuth onboarding. Gemini CLI and Codex get positive tool filters. Follow the target host's approval and data handling requirements.
2. Verify **Guarded personal ticket menu** after authenticating. Check a fresh, single page containing exactly `admetos_search`, `admetos_describe`, `admetos_read` and `admetos_read_group`. A single read and every group member must require `ifReadMatches`. Close the connection if this differs. A host can ignore filters or reuse cached tools.
3. Keep the approved `http/guides.json` and verify the single Markdown file. Review exact inputs and ticket requirements before any spend. A check does not reserve capacity. Reconcile missing responses in Accounts. Stop when the task ends and disconnect or revoke the credential.

For **local stdio**, the kit requires Node 22 or later and a personal ticket key in protected `ADMETOS_ACCESS_KEY`. Send `tools/list` on every new process before calling tools. An incompatible list or skill closes the adapter to further forwarding. It checks the shape of a guard locally. The server checks the actual value. Optional `ticketReads` and `requireAllTickets` are available only when advertised. The bridge supports the one Markdown skill and inventory prompt. Use direct HTTP for the optional search viewer.

For **xAI Responses**, a trusted server may provide a reviewed per-tool key and a subset of the four names. The adapter defaults to search and describe. Its returned object contains the bearer credential. Send it only within an approved provider integration. Never include it in logs or model-visible content. Direct hosts, including xAI, rely on Accounts and the authenticated gateway for enforcement.

Run `pnpm mcp:verify:ticket-clients` at the platform root. See the [decisions](../../docs/adr/0232-mcp-ticket-clients.md) and [local tests](../../docs/testing/mcp-evidence.md#personal-ticket-clients) for coverage and limits.

## Verify before installing

A checksum inside a download cannot tell you who built it. Obtain a trusted copy of this release or its offline toolkit independently, for example from the approved source revision in your organization’s change system. Confirm the workspace, gateway base, issuer, host and surface with the administrator. Do not take those values from the incoming ZIP.

- In **Client packages**, choose the expected client, workspace, tool list and optional product guides. Compare the server and sign-in issuer with Accounts. Expand **Verify a ZIP before installation** and select the unmodified archive. Only a byte-for-byte match passes. Changing the settings clears the result.
- At the command line, run the [verifier](verify.py) from `platform/integrations/mcp` in the trusted checkout. It uses Python 3.11+ and Node.js 22+ with no dependency install or network. Supply all settings explicitly. This example checks the fixture created above.

```sh
python3 -B verify.py /tmp/admetos-sandbox-zips/admetos-chatgpt-0.6.0.zip \
  --client chatgpt --workspace sandbox --surface core \
  --base https://mcp.admetos.invalid --issuer https://accounts.admetos.invalid
```

Supported clients are `chatgpt`, `claude`, `cursor`, `grok-cli`, `grok-build`, `gemini`, `portable` and `kit`. Add `--kit` to `pack.py` for the full kit too. The CLI prints the digest and exits 0 on a match. It exits 1 on a mismatch and 2 on invalid inputs or a verification error. The filename does not decide which contents are acceptable. The verifier reads no more than the trusted file size plus one byte. It never unpacks or executes the supplied file.

A rewrapped or edited archive fails even if its extracted files would be equivalent. Request a fresh build. Save the successful report with the approved source revision, client settings and trusted release provenance. This comparison alone cannot prove the publisher’s identity, tenant ownership, remote deployment state, marketplace approval or permissions. Follow the organization’s signing and change controls before distribution.

## Client decision map

| Artifact | Format and authentication | Decision and acceptance check |
| --- | --- | --- |
| `chatgpt/` | Root `plugin.json`, `mcp.json` and `extensions["com.openai"]`. Remote OAuth via dynamic client registration. | OpenAI requires server auth information on upload. Confirm callback and resource in the console. A native custom server also works without a package where the tenant permits it. |
| `claude/` | `.claude-plugin/plugin.json` and `.mcp.json` for Claude Code. | Validate the directory with the official CLI. For web and desktop custom connectors enter the HTTP endpoint in the appropriate client. |
| `cursor/` | `.cursor-plugin/plugin.json` and root `mcp.json`. | Matches the Cursor single-plugin template. Use `http/cursor.json` for a project connection without skills. Check the desktop and remote callback paths separately. |
| `grok-build/` | Agents Window plugin using the Cursor layout. | The editor documents the same plugin paths. The separate bundle lets administrators release to each host independently. |
| `grok-cli/` | Claude-compatible plugin for the Grok Terminal UI. | Enable only in a trusted plugin search path. Verify the listed skills and MCP connection in the installed terminal. |
| `gemini/` | `gemini-extension.json`, `GEMINI.md`, named HTTP server, `trust: false`. | The directly installable target is Gemini CLI. Review its consent and confirmations. No assumption about support in the Gemini consumer app. |
| `portable/` | Agent Plugins 1.0 root manifests and skills. | Validate both JSON documents against the [plugin](https://agent-plugins.org/schemas/1.0.0/plugin.schema.json) and [MCP](https://agent-plugins.org/schemas/1.0.0/mcp.schema.json) schemas. |
| `http/` | Plain MCP HTTP, Cursor, Gemini settings, Codex TOML and connection metadata. | Prefer OAuth discovery. Merge the chosen entry. Check for an existing connection to the same resource. |
| `stdio/` | Local Node.js bridge for hosts expecting newline-delimited MCP on stdin and stdout. | Supply `ADMETOS_ACCESS_KEY` from a secret manager, never argv. The fixed endpoint is generated locally. No redirects, credential results or automatic retries. |
| `xai/` | Responses API remote MCP tool object. | The API receives the literal bearer header. Use a separate short-lived key. Only search and describe are enabled by default. An empty allowlist is refused because it can mean all tools. |

The OpenAI [plugin guide](https://developers.openai.com/plugins/build/plugins) shows a per-server OAuth extension with the Agent Plugins schema identifier. The base MCP 1.0 schema currently rejects that additional field. The ChatGPT build follows OpenAI's documented shape. The portable build omits the extension. Test the portable file against the strict schema and the OpenAI fields separately. Directory approval and account linking require the actual host. There is no registered app id in this repository.

### In-chat search

Supported hosts can offer an [interactive search view](../../docs/specs/mcp-gateway.md#optional-search-view). It filters one response locally by text, effect, required preview, minimum approvals or restricted inputs. Expanding a tool shows the connection’s required fields and any independent approval minimum alongside the product information. The host still presents and authorizes every operation separately. No UI installation is required in these packages. The gateway serves a versioned MCP Apps resource when enabled. Check the target client's rendering policy before promising an inline display. For a public ChatGPT submission, follow the [operator checks](../../docs/runbooks/mcp.md#search-display-rollout).

### Adapter limits

The bridge accepts one JSON-RPC message per line, up to 1 MiB, and at most eight active requests. It bounds responses to 5 MiB and waits at most 60 seconds. A cancel notification stops the local wait. It cannot guarantee cancellation after a product receives work. Stdio is for this gateway's JSON responses. It does not proxy arbitrary streams or choose an endpoint from tool arguments. Only the generated modules contain a resolved endpoint. The xAI module returns an object containing a live credential, so never send it to a logger or a model as content.

## Skills

Maintain one source under `skills/`. Every plugin carries the same seven shared directories by default. On a host with [Skills over MCP](../../docs/specs/mcp-gateway.md#skills-over-mcp), select the remote `admetos-setup` skill from the trusted workspace server and approve the current file when asked. For example, on [supported Claude Code installations](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers), a server named `admetos` can offer `/admetos:admetos-setup`. Connector names and organization policies can change what appears. The plugin and server copies can both appear, so choose one source. On hosts with [MCP resources and prompts](../../docs/specs/mcp-gateway.md#agent-guides-and-prompts), open a skill as a Markdown resource, or select `admetos-inventory`, `admetos-plan` or `admetos-reconcile`. Prompt retrieval returns text only. Check any tool request separately.

After a shared skill edit run `pnpm mcp:guides` in `platform` to update the Worker’s copy. For product guides, [review the release record](../../docs/specs/mcp-product-guide.md#reproduce-and-publish-instructions) first. Run `pnpm mcp:clients:test` to verify the Worker resources match the plugin files.

| Skill | Task |
| --- | --- |
| [admetos-setup](skills/admetos-setup/SKILL.md) | Check issuer, workspace, connection and permissions. |
| [admetos-discover](skills/admetos-discover/SKILL.md) | Find and describe a live tool, follow cursors and interpret omissions. |
| [admetos-context](skills/admetos-context/SKILL.md) | Read the shared graph and preserve sources. |
| [admetos-operate](skills/admetos-operate/SKILL.md) | Separate reads and effects, bound cost, keep an intent key and verify results. |
| [admetos-change](skills/admetos-change/SKILL.md) | Review an action, preserve the condition, obtain permission, then submit once or stop. |
| [admetos-workflows](skills/admetos-workflows/SKILL.md) | Compare evidence, file discussions, project updates, inboxes, payment state and research. |
| [admetos-recover](skills/admetos-recover/SKILL.md) | Follow approval status, resume explicitly, reconcile uncertainty and request compensation. |

For a new product, use the [onboarding skill](engineering/admetos-onboard/SKILL.md) and [product guide](../../docs/specs/mcp-product-guide.md). Before rollout, follow the [release skill](engineering/admetos-mcp-release/SKILL.md). To enable them in a local agent that reads Agent Skills, install the two directories under `engineering/` into its reviewed skills directory, such as `~/.agents/skills/`. These workflows require a platform checkout and do not ship to end-user clients. Runtime skills cannot change permissions, cast votes or publish a new product.

### Comparisons across apps

Under **Product tools → Prepare a read list**, choose the caller and expand **Compare across apps**. Each task shows the release tool names, required scopes, eligible callers and limits on what you can conclude. Select **Check live availability** for the exact metadata check. You can start an empty caller draft with every eligible read or use manual review when the task needs spending scopes.

The [workflow guide](../../docs/specs/mcp-workflows.md) covers the six built-in comparisons. The complete kit includes `http/workflows.json` for [SDK verification](../../packages/sdk/README.md#check-a-reviewed-workflow). To change a task, edit [workflows.json](workflows.json), reproduce the signed discovery evidence and run `pnpm mcp:workflows` from `platform`. Review the generated files before releasing them. Never edit the generated `admetos-workflows` skill by hand.

### Product guides

To contribute a guide, prepare human instructions and run `admetos-conformance --guide-mcp` against the complete reviewed listing. Follow the [author and operator workflow](../../docs/specs/mcp-product-guide.md#optional-product-instructions). The [registry](guide-registry.mjs) reads the reviewed product IDs from [discovery.lock.json](discovery.lock.json). It verifies the selected bytes against the file digest and the release-specific review ID before packaging. Keep the file, its release and any external approval record together. A matching digest alone does not make instructions trustworthy.

Add reviewed product workflows to any of the seven profiles. In the offline builder open **Product guides**. With the command line repeat `--product` for each selection, in any order. Unknown and duplicate IDs are rejected. Specify the identical set when verifying a package. Your choices affect instructions only. Check live access in Accounts.

| Product ID | What the guide covers |
| --- | --- |
| [billing](products/admetos-app-billing/SKILL.md) | Compare balances, holds and workspace caps in micro-USD. |
| [candor](products/admetos-app-candor/SKILL.md) | Prepare supported answers, proposals and authorized disclosures. |
| [cards](products/admetos-app-cards/SKILL.md) | Check payments and distinguish minor currency units from wallet units. Isolate checkout credentials. |
| [collab](products/admetos-app-collab/SKILL.md) | Read visible discussions and notifications with attribution and pagination. |
| [connections](products/admetos-app-connections/SKILL.md) | Confirm provider, account, destination, cost and effect before a change. |
| [drive](products/admetos-app-drive/SKILL.md) | Locate a version, verify a stored bulk plan and control sharing or memory. |
| [messaging](products/admetos-app-messaging/SKILL.md) | Preview messages, distinguish consumption and handle a specifically authorized send. |
| [research](products/admetos-app-research/SKILL.md) | Bound charges, follow an existing job and qualify citations. |

From `platform/integrations/mcp` use a fresh output directory and independently confirmed addresses.

```sh
node build.mjs --workspace sandbox --base https://mcp.admetos.invalid \
  --issuer https://accounts.admetos.invalid --product drive --product collab --out /tmp/drive-collab
python3 -B pack.py /tmp/drive-collab /tmp/drive-collab-zips --kit
python3 -B verify.py /tmp/drive-collab-zips/admetos-chatgpt-0.6.0.zip \
  --client chatgpt --workspace sandbox --base https://mcp.admetos.invalid \
  --issuer https://accounts.admetos.invalid --surface core --product collab --product drive
```

The complete kit's `http/guides.json` supplies a server address and one manifest for each included file. Only trust entries the host operator has independently reviewed for that exact server and release. See [approved product guides](../../docs/specs/mcp-gateway.md#approved-product-guides) for a verified SDK read. Avoid loading a guide twice from the plugin and the server.

### Private product guides

A deployment with independent products can include their local skills in any of the seven client profiles. Start with [the owner's isolated signed-discovery test](../../packages/conformance/README.md#prepare-a-private-client-guide). Review the instructions as carefully as code run by an agent. Reproduce the file, verify who supplied it, compare it with the approved release and confirm the distribution group. A matching checksum cannot establish publisher identity, safe instructions or live availability.

**Prepare the selection.** Use a new, restricted build directory in a trusted checkout. Put only reviewed files such as `notes.guide.json` in a private source directory. Obtain each `fileDigest` independently through authenticated change control. In this Bash example, set `SOURCE` to that directory, `WORK` to an empty private directory and `NOTES_DIGEST` to the authorized `sha256:…` value. Replace the sample addresses and slug together.

```sh
umask 077
target=(--workspace sandbox --base https://gateway.example.org/tools \
  --issuer https://accounts.example.org --surface core)
node client-guides.mjs "${target[@]}" --source "$SOURCE" \
  --guide "notes=$NOTES_DIGEST" --out "$WORK/selected.json"
```

Repeat `--guide` for additional products. The CLI selects 1–12 distinct independent products by ID. It rejects overlaps with built-in guides, links, unrecognized fields, duplicate names, incomplete pins and changed bytes. Preserve exact UTF-8 with its final newline. Each skill fits in 16 KiB, each file in 40 KiB and the set in 512 KiB. The set is bound to the workspace, gateway, issuer and core or expanded surface. The client and separately selected built-in guides remain choices at packaging time.

Keep the JSON private. Record the printed `expected` fingerprint with the release. Another operator should reproduce it using the independently trusted inputs. Pass the reviewed fingerprint to the recipient separately from the file.

**Use the offline builder.** Check the gateway and issuer. Choose the workspace and tool list. Under **Private guides**, choose the JSON set, paste its separately verified fingerprint and select **Check and include**. Compare the displayed app IDs with the approval. Add any built-in guides separately. A change to the workspace, surface, file or fingerprint blocks both download and ZIP verification until you recheck or explicitly remove the private guides. The file stays in memory. The page never displays its instructions. Review them in the trusted release environment.

**Use the command line.** Set `GUIDES_DIGEST` from the independently trusted selection record. Use both flags when building and verifying. Here the workspace also includes the built-in Drive instructions.

```sh
chosen=("${target[@]}" --product drive --guides "$WORK/selected.json" \
  --expect-guides "$GUIDES_DIGEST")
node build.mjs "${chosen[@]}" --out "$WORK/kit"
python3 -B pack.py "$WORK/kit" "$WORK/zips" --kit
python3 -B verify.py "$WORK/zips/admetos-chatgpt-0.6.0.zip" \
  --client chatgpt "${chosen[@]}"
```

Keep outputs inside the approved organization. For hosts without a plugin loader, the complete kit includes `http/private-guides.json` and the local files under `http/skills/`. That index describes only bundled files. The gateway resource list and `http/guides.json` stay unchanged. Verify every tool with live discovery before use. A ZIP cannot grant access or register a product. If instructions are withdrawn, revoke any affected rights in Accounts, withdraw the package from distribution and replace every local copy.

See [release decisions](../../docs/adr/0225-mcp-client-guides.md) and [coverage](../../docs/testing/mcp-evidence.md#private-client-guides).

### Select guides from a checked deployment

Use this optional operator step when every service in one [checked proposal](../../docs/specs/mcp-service-composition.md#export-checked-guide-targets) has a reviewed private guide. Keep the catalog and target file restricted to the release team. Together they reveal the entire stage. Continue to use the direct selection above for individually reviewed guides.

1. Check the complete proposal against the approved base. Reproduce `targets.json` with `--guide-targets`. Set `TARGETS_DIGEST` from an independent check. Verify the release IDs and review each workflow against the corresponding manifest. An unchanged tool listing or binding can accompany a new release.
2. Use the `target` array, `SOURCE` and `WORK` from **Private product guides**. Give one independently approved file pin per target with `--guide`. The example assumes a two-app proposal. Use a private directory with no concurrent writers.
3. Reproduce the printed `expected` value independently. Deliver it to the release operator as `CATALOG_DIGEST` through authenticated change control. Verify the target, decision and file pins again before distribution.

```sh
node client-guide-catalog.mjs "${target[@]}" --source "$SOURCE" \
  --targets "$WORK/targets.json" --expect-targets "$TARGETS_DIGEST" \
  --guide "notes=$NOTES_DIGEST" --guide "tasks=$TASKS_DIGEST" \
  --out "$WORK/catalog.json"
```

The catalog contains file pins and review IDs for all 1–64 services in the checked stage. It binds one address, workspace, issuer and tool surface. It contains no skill text. The builder checks the registered binding, listing and counts against each guide, including the one principal per tool rule. Both new files have a 64 KiB ceiling. They use the same canonical encoding and single-link regular file rules as the guides.

Select 1–12 products with repeated `--select`. Only selected guide files need to be present for this step. Direct pins and catalog selection cannot be mixed.

```sh
node client-guides.mjs "${target[@]}" --source "$SOURCE" \
  --catalog "$WORK/catalog.json" --expect-catalog "$CATALOG_DIGEST" \
  --select notes --out "$WORK/selected.json"
```

This produces the same `selected.json` and `expected` as the direct example. Follow **Use the offline builder** or **Use the command line** above with that selection. Share only what the intended recipients need. Never include the operator inventory in the kit. There is no network lookup, expiry or revocation inside a local guide. On a release or policy change, check live access, withdraw obsolete kits and reproduce the proposal, catalog and selected files. See [decisions](../../docs/adr/0252-mcp-deployment-guides.md).

### Install skills separately

For a skills-aware host with a direct MCP server entry, choose a trusted local skills directory. Run from `platform`. Each directory contains a single `SKILL.md`. The public plugins carry the seven shared skills and any selected product guides. The two engineering skills belong with maintainers.

```sh
pnpm mcp:skills --set agents --out /path/to/host/skills
pnpm mcp:skills --set products --product drive --product collab --out /path/to/host/skills
pnpm mcp:skills --set engineering --out ../.agents/skills
pnpm mcp:skills --set engineering --out ../.agents/skills --check
```

Use `--set products` without a filter for all eight product guides. With no filter, `--set all` installs the 17 standard files, including seven shared, eight product and two engineering skills. `--set all --product drive` selects ten. The [installer](install-skills.mjs) also runs directly with Node. The checkout-local `.agents` directory is ignored by Git. Keep it private. The installer checks existing skill files before writing, leaves unrelated skills alone and refuses different contents or symbolic links in the selected entries. Use `--check` to report missing or changed skills without writing. Resolve local modifications separately and use a directory under your control. Running this command does not configure a server or authorize any connection.

### Verify a skill selection

For a host that loads local Markdown instructions, first choose the smallest set. The three special profiles are independent of `all`.

| Set | Contents | Use |
| --- | --- | --- |
| `agents` | Seven shared skills | A standard workspace connection |
| `products` | Selected app guides | Only the reviewed product instructions |
| `engineering` | Onboarding and release | A maintainer in a trusted checkout |
| `all` | Shared, selected product and engineering skills | A maintainer who needs all three |
| `governed` | [One agent skill](agents/admetos-agent-reads/SKILL.md) | A governed read run with the exact approved arguments |
| `ticketed` | [One personal ticket skill](agents/admetos-ticket-reads/SKILL.md) | A [guarded connection](../../docs/specs/mcp-gateway.md#guarded-personal-ticket-menu) with a key limit or one-time OAuth selection |
| `practice` | [One practice skill](practice/SKILL.md) | A host configured for the [offline server](practice/README.md) |

For a dedicated directory use `--exact`. Review from trusted release code on the approving machine.

```sh
pnpm --silent mcp:skills --set governed --exact --plan
```

This prints one JSON object with the version, profile, exact mode, name, size and digest of each file, and the selection `id`. Read each selected file and decide which server, task and rights it may accompany. Deliver the approved `id` to the installer through a separate trusted channel. On the target, set `PIN` to that value and `DEST` to the protected, dedicated skills directory. Run with the same release, set, products and directory mode.

```sh
pnpm mcp:skills --set governed --exact --out "$DEST" --expect "$PIN"
pnpm mcp:skills --set governed --exact --out "$DEST" --expect "$PIN" --check
```

- A stale ID stops before any installation. `--check` never creates a file. Use the same approved ID when reviewing an existing tree. A checksum can detect a difference only when the approved value is trustworthy. The plan neither signs nor authorizes a connection.
- Exact mode rejects unexpected entries, symbolic links on the directory path, extra links to a selected file and, on POSIX, group or other write bits on the target, its skill directories and files. Use the actual path, including on systems with linked temporary directories. Check platform ACLs, ownership and parents separately. Without `--exact` the installer checks the named files and permits unrelated entries.
- Trust the checkout and restrict writers for the entire operation. Keep the host stopped during changes. Installation across multiple files can be interrupted. If it fails, leave the old host configuration in place, inspect any partial tree and verify a fresh directory before switching. Remove stale directories from the host search path. Keep approvals for other profiles separate. The installer never replaces or removes files.
- The [selection contract](../../docs/adr/0230-mcp-skill-installation.md) covers these local skills. For independent product instructions use the [private guide procedure](#private-product-guides). For hosted clients verify the complete [release package](#evidence-and-release-checklist) and the live connection.

## Evidence and release checklist

The [evidence report](../../docs/testing/mcp-evidence.md) separates schema checks, CLI validation, client simulations and actual deployed tests. On each release regenerate a sandbox, run the tests above, and then use the host versions selected by your organization.

```sh
claude plugin validate --strict --profile directory /tmp/admetos-sandbox/claude
gemini extensions validate /tmp/admetos-sandbox/gemini
```

For Cursor's multi-plugin template checker, place one generated directory in a disposable template and add its local source path to that template's marketplace manifest. Run the upstream validator there. A distributable single plugin has its manifest at the delivered path. Optional hooks are intentionally absent. A development sandbox should never be submitted as a public plugin.

Verify one real non-production tenant on every intended host. Confirm the OAuth prompt, PKCE and callback, display the expected workspace, check search and one permitted low-sensitivity read, tighten the connection and repeat, then revoke the session or key. Keep test data out of public releases. Hosting, branding, legal review and vendor approval are separate release actions.

### Host references checked 26 December 2026

- OpenAI [build and upload](https://developers.openai.com/plugins/build/plugins), [skills](https://developers.openai.com/plugins/build/skills), [authorization](https://developers.openai.com/plugins/build/auth) and [ChatGPT connection](https://developers.openai.com/plugins/deploy/connect-chatgpt).
- Anthropic [plugin manifest](https://code.claude.com/docs/en/plugins/manifest-reference) and [Claude Code MCP](https://code.claude.com/docs/en/mcp).
- Cursor [plugin template and checker](https://github.com/cursor/plugin-template) and [MCP reference](https://cursor.com/docs/context/mcp). Cursor documentation links redirected to Grok Build during this review.
- xAI [Agents Window plugin formats](https://docs.grok.com/build/agents-window/reference/plugins), [MCP callbacks](https://docs.grok.com/build/agents-window/mcp), [terminal plugins](https://docs.grok.com/build/features/skills-plugins-marketplaces) and [remote MCP tools](https://docs.grok.com/developers/tools/remote-mcp).
- Google [Gemini CLI extensions](https://geminicli.com/docs/extensions/reference/) and [MCP configuration](https://geminicli.com/docs/tools/mcp-server/).
- MCP [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http), [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization) and [versioning](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning).
