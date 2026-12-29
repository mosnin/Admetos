# Choose what each AI connection can do

Use **Accounts → MCP permissions** in a verified browser session. The address is `<Accounts issuer>/mcp-permissions?org=<workspace slug>`. Confirm the displayed workspace, connection and server URL. The same settings apply to the short tool list, `/all`, direct tool calls and the gateway's search and execution tools.

## A safe first connection

1. Confirm the workspace. Before linking a new host, decide if you need the [individual selection requirement](#require-individual-selections). It can block existing clients that currently inherit access. Use a test workspace or review those clients first.
2. In **All my AI connections**, choose **Require individual selections** if that is the intended rule. Preview and save. A workspace admin can make it mandatory for every member and agent.
3. Connect the host by OAuth. For a new host, [choose specific reads at sign-in](#choose-specific-reads-at-sign-in) and skip to step 6. For the Drive example on an existing connection [select only `drive:read`](#choose-oauth-permissions). For a key-only host allowed by your workspace, [create a fixed read key](#create-a-fixed-read-key) with `drive_list_files` and `drive_search_files` and skip to step 6. Keep credentials in the host's secret store. A client may report an empty product catalog at this point.
4. Return to **Edit permissions for**. Select the OAuth client or key by name and id suffix, then choose **Review access**. Find app id `drive` before editing. Select **Only selected tools** and check `list_files` and `search_files`. Use [Preview required scopes](#use-just-the-required-scopes) and confirm that only `drive:read` is checked. Leave graph access unchecked. This example allows discovery of permitted file names and metadata.
5. Choose **Preview changes**. Check the additions, removals and scopes on this page, any selections to be forgotten elsewhere, and the graph transition. Choose **Save permissions**. Verify the saved revision.
6. Run `admetos_search` with `{"app":"drive","effect":"read"}` and `admetos_describe` with `{"name":"drive_list_files"}`. Confirm the offered tools and any limitations. No data read or write is needed just to test setup.

## Pause or limit access

1. In **Accounts → MCP permissions**, check the workspace. Select the person, team, agent, client, key or workspace in **Edit permissions for** and choose **Review access**.
2. Choose **Pause or limit access**. Confirm the displayed workspace, target and revision. Review the saved permissions separately if they might have changed.
3. Choose a limit, then **Review limit**. Confirm within five minutes. If this may restore access, check the saved choices on every page before checking the acknowledgment. Select **Apply limit**.
4. Check the saved revision. For an individual connection open **View current access**. Check higher levels, expiration and current grants. For incident containment, follow the [operator procedure](../runbooks/mcp.md#incident-playbook).

| Choice | What it permits within existing access |
| --- | --- |
| **Paused** | No new product or graph access. Already signed requests can finish. |
| **Basic reads only** | Eligible product reads with read-specific scopes, such as `drive_list_files`. |
| **Product reads only** | Eligible product reads including those using `drive:app` or `connections:use`. For example, `candor_evidence_list` needs the first of these. |
| **Use saved permissions** | Lifts this extra limit. The underlying permission settings, including later edits, still apply. |

All three limits turn off the workspace graph. Both read levels require current declarations with explicit read eligibility and exclude paid scopes, credentials and secret areas. A read can still reveal sensitive information. The [implementation rules](../adr/0173-mcp-safety.md) apply to the effective grant. An inherited selection can include future installations. Use a custom selection to keep the exact product and tool list.

The strictest active limit wins. A team pause still blocks a person who just restored their own settings. Applying and lifting the limit preserves all underlying choices, including deadlines, earlier OAuth reviews, application versions, graph choices and off-page selections. A regular save can change those choices while the limit is active. **Turn off** replaces the selection. Use **Paused** when you need a reversible stop.

This control does not revoke credentials. A fixed key can be stopped by a parent setting or revoked. A compromised credential needs revocation. A pre-upgrade rule already using the last 18 bytes of its size allowance may require a smaller saved selection. For immediate containment, choose a suitable parent restriction or revoke the affected grant.

For offline verification, [compare the receipts](#compare-two-saved-revisions). Check both the current restriction and the underlying choices. A change to the underlying permissions can remain hidden until a pause is lifted. The [CLI](../../packages/conformance/README.md#compare-private-permission-receipts) `--no-expansion` check requires adjacent revisions, no weaker safety level, and no expansion either with or without this extra limit.

## Require a preview for changes

In **Pause or limit access**, find **How changes are submitted**. Choose **Review requiring a preview**, inspect the target and consequences, then **Apply limit**. Keep client confirmation enabled. An agent can request its own preview. If someone must decide, [set an independent approval minimum](#independent-approvals) and check the workspace policy in Govern.

With this setting, an eligible change needs a [matching preview](mcp-gateway.md#review-one-change) from the same connection. The gateway blocks direct actions, automatic undo and execution of earlier unreviewed approval requests. Products without complete permissions and tools that issue credentials are excluded. Eligible reads stay available under the existing limits. Graph settings do not change. A credential already issued can finish during its remaining lifetime.

Check **View current access** on a connection to see which levels require review. A workspace, team, personal rule or connection can impose the limit. Ordinary edits preserve it, including during a pause. Fixed read keys already exclude changes. When removing a requirement, inspect the underlying permissions on every page. Select **Review removing the requirement** and explicitly acknowledge the change. A requirement at any other level still applies. Compare saved revisions with independent audit fingerprints. See the [decision record](../adr/0183-mcp-review-limit.md).

## Independent approvals

In Accounts, open **MCP permissions**, choose a workspace, team, your own access or an editable connection, then choose **Pause or limit access**. The **Independent approvals** form sets four counts.

| Example setting | People | Of whom admins | What a qualifying vote set can look like |
| --- | ---: | ---: | --- |
| Ordinary writes | 2 | 1 | A member and an admin, or two admins |
| Irreversible actions | 3 | 2 | Two admins and a third person |

The requester, anyone in the requester's delegation chain and agents cannot count toward these minimums. An owner qualifies as an admin. Each person counts once. Destructive actions, external actions and writes the product marks irreversible use the second row. Keep each number in that row at least as high as the one above it. Use zero in the first row to require independent approvals only for irreversible actions. Use four zeros to remove this extra restriction here.

Choose **Review approval requirements**, check the target, counts and current access, then **Apply limit**. Reducing any count needs acknowledgment even during a pause. The review expires after five minutes. Verify the resulting activity event and save the receipt privately. **View current access** shows the effective minimum for each tool on an individual connection. Current workspace, team, personal and connection requirements combine by taking the largest count in each position. For example, three people with one admin plus two people with two admins requires three people including two admins. Another level may keep the same requirement in force after you lower yours.

While any minimum applies, **all** product changes require a matching preview. This also removes credentials, direct actions, automatic undo and older products with incomplete tool permissions. Reads and workspace graph access retain their own rules. The separate preview setting survives a change to the approval counts. A tool with no extra minimum can still require approval or be refused by policy.

Make sure enough other people can decide before enabling the setting. A personal workspace with a single member cannot satisfy a requirement for another person. A blocked identity, missing private connection, unavailable Govern service, insufficient approvals or changed role can stop the action. There is no emergency bypass. Approval does not fix the record's version or guarantee a provider outcome. See [how it runs](mcp-gateway.md#independent-approval-checks) and [how an operator verifies the deployment](../runbooks/mcp.md#independent-approval-rollout).

## Limit change inputs

Use this when a tool may change something, but only with specific values. In Accounts, open **MCP permissions** and check the workspace and the level you want to edit. Choose **Limit change inputs**. Owners and admins can edit shared levels. A person can edit their own level and supported connections. A key issued with a fixed read list cannot make changes.

| Example | Choose | What this enforces |
| --- | --- | --- |
| Keep a web search below a price | Research → `maxCostMicros` → `search_web` → enter `25000` | The request must include a cap no greater than US$0.025. The product can still reject the price. |
| Allow just one task processor | Research → `processor` → `start_task` → check `lite` | Every matching call needs the explicit value `lite`, even if the product has a default. |
| Restrict review submissions | Candor → `recipientDomain` → `review_submit` → enter `partner.example` | The call must supply that exact lowercase domain. No subdomain is included. Candor checks the review’s own recipient. |
| Keep a second condition on submissions | Candor → `itemCount` → `review_submit` → enter `5` | Supply the actual item count. A maximum of five does not authorize changing the recipient. |
| Limit evidence visibility changes | Candor → `tier` → select the relevant tools and permitted values | Each selected tool needs an allowed tier. Candor still checks the requested transition and the actor’s rights. |

1. Check every tool to which the new value should apply. A single field can cover several named tools, such as the five paid Research calls. Unchecked tools keep their previous rules. If other tools could accomplish the same task, remove those tools or limit them too.
2. Use whole numbers for maxima and up to eight distinct exact choices per field. Separate lowercase domains with commas. No wildcards, paths, email addresses or automatic conversions. A level can hold up to 32 tool and field pairs across apps within 16 KiB. The document also needs room for emergency controls.
3. Choose **Review limit**. Verify the workspace, level, app origin, affected tool names, old and new values and expiry. Confirm any expansion explicitly, then **Apply change** within five minutes. Use **View current access** on the actual connection and check the affected fields.
4. To edit a limit, select the tool again and replace its value. To remove one, use **Review saved limits**, then **Review removal**. Read the warning even when access is paused. Removing the last limit on an app can also restore direct changes, credential tools and automatic undo. If the save status is uncertain, inspect the latest saved revision and audit before trying again.

**Combined rules.** The smallest maximum and only the shared choices survive. For example, a workspace cap of 9,000 and a personal cap of 6,000 allow at most 6,000 micro-dollars per call. Disjoint choices remove the tool. A user can see that a field is restricted without learning a parent’s saved values. The app may still require stricter values. Zero excludes paid calls with a positive minimum.

**Other effects.** A limited app needs a [matching preview](mcp-gateway.md#restricted-change-inputs) for every change. Set [independent approvals](#independent-approvals) too when a person must decide. A per-call limit does not cap a sequence of charges. Configure a separate authoritative spending budget. Use the product’s own object and disclosure rules for data access. Input limits apply to calls through this gateway.

**When the app changes.** A changed installation can block the entire app, including reads. Review the new origin, version fingerprints, declarations and choices with a workspace admin. Use **Review all limits for the new version** only after verifying the mapping. A tool selection pinned separately may also need renewal. If a rule has no match, keep access blocked until reviewed. You can still retire obsolete limits after uninstall. Renewal and removal affect only the selected level.

## Workspace roles

A product can limit a tool to specific workspace roles. An owner or admin can set a workspace ceiling that includes those tools. A team's choices cover people across eligible roles. Your own connections can select only tools allowed for your current role. A separate agent grant never receives a person's role. For example, a member can list their own cards. A workspace payment lookup requires an owner or admin, or an eligible agent checking its own payment.

Check **Current MCP access** again after a role or installation change. If a custom selection for a changed app stopped working, review the parent policies and the current app binding before saving a new selection. A role change can also require a new sign-in. See [how the checks combine](../adr/0134-mcp-product-audience.md).

## Choose OAuth permissions

On **Connect an MCP client**, check the workspace name and slug, the issuer address in your browser and the return destination. The client supplied its own name. If anything is unexpected, choose **Deny**. Denying this request leaves any older approval in place. To end it, revoke the connection in Accounts.

Select only the requested permissions you need. For a one-time Drive lookup with known inputs, consider [one-time OAuth reads](#choose-one-time-oauth-reads). For an ordinary read-only Drive connection choose `drive:read`. Leave **Stay connected**, **Shared workspace data**, paid operations and all write permissions unchecked. Choosing **Allow selected** with no optional permissions gives sign-in only when the host requests `openid`. The host may still show gateway controls and general guides. It has no product or graph permissions from sign-in alone. A host that cannot use a smaller grant may ask again or report a connection failure. Check compatibility before granting anything more.

**Stay connected** permits refresh without another sign-in. **Shared workspace data** permits `events:read` across apps, subject to the [graph choices](#shared-workspace-data). Both are independent of product tools. **Paid operations** can incur charges. Scope approval is a ceiling. Current workspace, team, person, installation, tool selection, policy and record access can reduce it further.

When a host asks again, previously approved scopes in that request start checked. **Allow selected** replaces the whole previous consent for this user, client id and workspace, including scopes the host left out this time. Removing a permission retires existing refresh grants and pending authorizations. Other sessions using the same registration here may need to reconnect. Existing access tokens keep at most the permissions continuously allowed until they expire. Reapproving later cannot give those old credentials a withdrawn scope back. Revoking the connection stops those tokens altogether at the next live check.

A review in another tab may be stale. Restart from the host and inspect the current choices. For an unattended connection use the appropriate key or agent limits. Never provide a session cookie or token to an agent to complete a review.

## Choose specific reads at sign-in

For a new connection, use **Choose specific reads** on **Connect an MCP client** to start with just a few tools. This is a separate form. It ignores the checkboxes for the ordinary authorization. The host must have requested suitable permissions, and this client registration must have neither an existing consent nor a saved selection for you in this workspace.

1. Verify the issuer, workspace slug, client and return destination in your browser. The client supplied its own name. If a sender proof is mandatory, check for DPoP. Keep the whole page, its address and all login details out of chat.
2. Pick a maximum time, from 15 minutes to 30 days. The default is one hour. Leave **Allow token refresh** off for a one-time lookup. The option appears only when the host requested it.
3. Choose tools from the app sections or paste one [person’s read list](#prepare-a-read-list) under **Use a read list instead**. For example, check `drive_list_files` and `drive_search_files`. Checkboxes only cover the current page. Changing pages clears unsaved choices. Use a list for up to 64 reads across 12 apps. Do not enter arguments, links or secrets.
4. Select **Preview read access**. Compare the exact names, scopes, refresh choice, destination and UTC end time. Time runs from this preview. An earlier parent deadline wins. For the Drive example, expect `drive:read` plus `openid` if requested. A host can supply any arguments the tool accepts. Results may contain private data. No writes, charges or graph tools are included.
5. If the list is correct, check the confirmation box and choose **Connect with these reads**. Only you should do this. Otherwise use **Start over** or **Deny**. The preview expires within five minutes. If the host fails to finish, check **MCP permissions** and the connection before trying again. The selection can already be saved.
6. [Check current access](#check-current-access) for this exact client. Keep the selection in place. All sessions of that client registration for your account in this workspace share it. A fresh registration needs its own approval. Check any [saved receipt](#verify-a-saved-revision) and [check the read list](#check-a-read-list-after-setup) before relying on the tools.

The end time stops product access under this selection. It does not sign you out, cancel refresh tokens or delete copies of prior results. A later edit in **MCP permissions** can reduce access, including disabling every grant. Broadening the settings cannot add a tool to the original grant or extend its deadline. Its refreshes and new sign-ins keep that first limit by default.

For a wider grant, review the exact client under **MCP permissions** first. Check the settings revision, tools and end time. Then request a new consent screen from the host. Only if you want the change, select **Remove the first read limit for new sign-ins** and check the scopes. This is a one-way change for this consent. From this sign-in onward new authorizations use your current editable settings. Earlier limited grants keep their original restriction. Scopes such as `drive:app` and `connections:use` can then enable actions if your editable settings allow them. Changing a registration, even temporarily, retires the initial grants. Check any new registration independently before approving it. Revoke the connection to end sign-in. For immutable arguments use [one-time OAuth reads](#choose-one-time-oauth-reads) on a fresh connection. A [fixed read key](#create-a-fixed-read-key) also supports shared lifetime limits if the workspace allows keys.

If the option is missing, check the client, requested scopes and any previous consent or restriction. For an existing connection, use **MCP permissions** to review individual tools. For a workspace that requires registration approval, follow [client review](#review-which-clients-can-connect) first. If a product or permission is missing, stop and check the installation and effective limits. A host that insists on broader access may be incompatible.

## Choose one-time OAuth reads

Use **Choose one-time reads** for a short task where you already know the tools and arguments. For instance, a reviewer needs the metadata and first few bytes of one specific file. Approve one ticket for each of two tools. Repeating the metadata request cannot use the content ticket. Each read concerns current data. File contents and permissions can change after review.

1. Start a connection from a trusted host. On **Connect an MCP client**, verify the issuer, workspace, registered return address and proof mode. Choose **Choose one-time reads**. The host must have requested the necessary scopes. If you already approved this registration, first review what disconnecting it will interrupt. An existing editable client selection remains in force.
2. Pick a maximum duration from 15 minutes to 30 days. The default is one hour. The clock starts at preview and an earlier limit wins. Leave refresh unchecked unless needed. The same tickets cover every access token, refresh and new sign-in for the consent.
3. Select 1–12 eligible reads or paste a [person list](#prepare-a-read-list). Enter **Exact arguments for every read** following the [input rules](#restrict-the-read-arguments). Verify the file identifier privately. Use the exact arguments the host will supply, including any defaults. For example, after substituting the reviewed file identifier, the following object authorizes two different reads.

   ```json
   {
     "drive_get_file": { "file": "REVIEWED_FILE_ID" },
     "drive_read_file": { "file": "REVIEWED_FILE_ID", "maxBytes": 9 }
   }
   ```

4. Choose **Preview read access**. Check the full tool names, argument values, permissions, deadline, refresh choice and destination. Keep the approved list and JSON in private storage if you need a receipt check. Never paste a credential. To change a value, start over. Only you should confirm **Connect with these reads**.
5. Tell the host to use exactly those arguments. Choosing a task in Accounts does not deliver them to the host. Discovery and validation spend nothing. A ticket counts as issued as soon as Accounts grants the product call. A lost reply, service failure or record refusal can leave no result and no ticket to retry.
6. In **MCP permissions**, choose the client and find **OAuth task · One ticket per selected tool**. Reload for current **Issued** or **Unused** status. Unused still requires current access. A grouped request may succeed for only some tools. Never replay the whole group on an uncertain result.
7. To stop the task, turn off access or disconnect the client. Narrower settings apply immediately on the next live check. Widening them cannot add tools, alter arguments, extend the task or restore spent tickets. A new task or ordinary access requires disconnecting and authorizing again. This can affect all sessions on this client in this workspace.

### Verify the task

Under **Download the task receipt**, save the private JSON. Get the matching SHA-256 independently from **Audit log → MCP settings → OAuth read task** with a workspace administrator. Check actor, time, workspace and connection. The same-page fingerprint only helps locate the record. Avoid sending the file, inputs or login information to an agent.

In the offline toolkit choose **Product tools → Verify a saved receipt → One-time OAuth reads · exact task**. Supply the file, independent fingerprint, original person list and original argument JSON. The check covers each tool’s own scope assignment and arguments, even when two assignments have the same overall scopes. A receipt for editable settings or an access key fails this check. Close the panel to clear it. [Command-line and library verification](../../packages/conformance/README.md#verify-a-one-time-oauth-task) is also available.

The receipt covers the original task. It cannot establish current access, spending, delivery, product behavior or the trustworthiness of the independent audit source. Keep it and any original values under your retention policy. A leaked file can enable guesses about small sets of possible arguments. Disconnecting removes the stored task and ticket history. Separately retained audit records and previously downloaded copies may remain.

## Disconnect an OAuth client

Use this when a host should lose its authorization or when you need a different one-time task. For a temporary stop you can [pause access](#pause-or-limit-access) and keep the approval.

1. Sign in directly to Accounts. Open **MCP permissions** in the correct workspace. Select the OAuth client and choose **Review access**, or open **Your OAuth connections**. The latter includes saved approvals for inactive registrations.
2. Find the connection using the workspace, name and last eight characters of the consent ID. The client supplies the name. Choose **Review disconnection**. Compare the current callback origins and registration fingerprint, when available, with a trusted record. A disabled registration can still be disconnected. Cancel if the identity is uncertain.
3. For a one-time task, first [save the receipt](#verify-the-task) if needed. Once disconnected, the original approval, remaining tickets, per-position history and download are unavailable. The workspace keeps its audit history.
4. Check **End this connection on all my devices in this workspace** and choose **Disconnect client** within five minutes. This ends consent and refresh for this client in the selected workspace, including other devices using the same authorization. Already authorized operations can still finish. Files and other results previously copied to a host remain there.
5. Confirm that the record is gone from **Your OAuth connections**. An administrator can check **MCP client disconnected** in the workspace audit. A stale or uncertain reply calls for checking the saved state first. Static MCP controls can still appear until the signed token expires. A live search or product call needs current authorization.

Your access keys, other workspaces, other users, saved tool limits and workspace registration reviews stay intact. For a new task, begin a fresh request from the trusted host. Use the same approved registration if the workspace requires it. Check the saved limits again. A host can ask for permission to reconnect. An agent must never initiate disconnection or create a replacement allowance on its own.

## Check current access

In **MCP permissions**, choose a specific OAuth client, access key, specialist setting or active workspace agent. Select **Review access**, then **View current access**. The link appears on individual connections. A personal, team or workspace rule defines only one part of the answer.

**Current MCP access** uses the saved settings even if an unsaved change is open in another tab. It does not use the key, refresh a session or call a product. It shows how workspace, team, personal and connection limits combine. Check each level for **Off**, an expired deadline or an individual selection requirement. An administrator can also block a whole client class or require an approved OAuth registration.

The first two counts cover the current page. Open an app to see eligible tool names, effects, required scopes and warnings. Use **Next apps** for larger workspaces. Tools from incompatible or unreviewed installations are omitted. The **Graph** count and **Graph reads** list apply across all pages. They show the result of the [individual graph choices](#shared-workspace-data). A changed policy or membership can narrow the next page immediately. **Edit limits** returns to the saved selection.

The [report](../adr/0125-mcp-current-access.md) shows the maximum permitted by current Accounts settings, assuming a live session and token. An actual token may have fewer scopes or expire sooner. An app may be disabled at the gateway. The product still checks the caller, link, record and transaction. Use `admetos_search` and `admetos_describe` through the intended connection to check what the gateway actually offers.

## Prepare a read list

For a connection that only needs a few reads, use a short text list to propose the selection. Use this on a specific OAuth client, editable key or agent. For a new [fixed read key](#create-a-fixed-read-key), use the same person’s list before issuance. It cannot manage a workspace, team, personal default or specialist session.

1. Open the [offline toolkit](../../integrations/mcp/README.md#build-an-offline-toolkit), choose **Product tools → Prepare a read list** and select the caller. For a personal key or an OAuth client acting for a person, choose **Member**, **Admin** or **Owner**. A verified agent uses **Agent**. Each choice keeps a separate draft for this tab. The role only filters the offline choices. The list itself cannot change a role.
2. Pick individual tools. Switch applications to combine them. Review **Minimum scopes**. Expand **other tools** when shown. This compares the caller and all selected scopes with each built-in product. For example, selecting the Connections Cloudflare account list also shows DNS record changes that share its scope. The extra tools stay outside the prepared list. The [comparison](../adr/0137-mcp-scope-coverage.md) cannot predict live access or include other apps beyond this build. Grant the narrowest upstream scopes the client supports and keep the tool selection in Accounts. **Select text** highlights the whole list. Copy it, or download the text file. Never put credentials in this file.
3. In Accounts, open **MCP permissions**, confirm the workspace and select the connection. Choose **Review access → Use a read list**. Paste into the field and choose **Preview read list**. Only select tools visible on the current page. A single app can be found by ID. If the tools span pages, use manual selections on each page instead.
4. Review the exact tools and scopes, additions and removals, other pages, end time and graph setting. A read can expose names, messages or documents. A list from a colleague or an agent is an untrusted proposal. A familiar name may have different behavior in another environment. Check the app owner and the live description independently.
5. **Save permissions** applies the checked boxes. The prepared choice replaces the entire connection selection, including other pages. It switches graph access off and retains any end time. An expired selection stays expired. Leave the page without saving to cancel. Edits to the checkboxes change the proposal. Preview them again before saving.
6. Refresh discovery on the connection. Check one intended name and at least one excluded name without performing a write. For a saved selection that exactly matches this format, **Saved list to copy** is available under **Use a read list**. This never copies the old authorization, binding, graph setting, subject or timer.

Example for a person with access to both Collab and Drive

```text
admetos.read-list/v1 person
collab_list_threads collab:read
drive_list_files drive:read
```

Each row is a canonical product name followed by all of its required scopes, separated by single spaces. Use dotted product names as declared, never host aliases. The first line must end in `person` or `agent`. The bound is 64 distinct tools from up to 12 apps, 24 KiB of printable ASCII with LF or CRLF line endings. A trailing newline is optional. Comments, duplicate scopes within a row, extra arguments and URLs are invalid. Treat the file as internal because it reveals product and tool names.

A list grants no access. Accounts checks the current installation, parent limits, caller, tool, scopes and the version of each app displayed when the page loaded. Only the stateless protocol and explicit read declarations without credentials, secrets, irreversible effects or known spending scopes qualify. New scopes need explicit review. The [scope list](../../packages/contracts/src/mcp-read-list.ts) makes two exceptions for mixed capabilities on installed products, `connections:use` for provider operations and `drive:app` for attachment access. Both trigger a reminder. These scopes alone cannot enforce a read-only connection. Keep the exact tool selection, confirm the product’s record rules and avoid granting the same scope to another interface by mistake. Neither scope is available in a new product’s read-only pilot.

The list does not attest to an earlier version of a tool. If any check fails, reload the editor and review the whole list against the current choices. A missing upstream scope, a blocked client or a policy restriction must be resolved separately. See [the format and proof](../adr/0109-mcp-read-list.md).

## Approve a short agent task

A Govern operator can give one named agent a short-lived selection. Use a list headed `admetos.read-list/v1 agent`. Review every tool and scope with the workspace owner. A person’s list, access key or OAuth consent cannot be substituted.

1. In **Accounts → MCP permissions**, select the workspace and the agent. Check the allowed products, deadline, individual selection requirement and any safety limits. If a saved selection is required, save it before asking Govern for a token.
2. Approve the exact names for this task. For known record ids or filters, approve each argument object as well. Use an empty object for a read with no inputs. The operator can prepare this with [the SDK](../../packages/sdk/README.md#govern-agent-reads).
3. Ask the host to check each name against current authorization. Keep arguments in the trusted host. If a product, selected tool or input is refused, stop and review the task. Never ask for a broader agent credential to proceed.
4. Remove an app, change a permission, pause the connection or revoke the agent to stop later calls. A response already issued may still arrive. Generic agent credentials, direct app tokens and third-party permissions have their own lifetimes and controls.

A token lasts at most five minutes. By default the same approved read can run again during that window. For a single attempt at each approved read, ask the Govern operator to use [one ticket per selected tool](mcp-gateway.md#one-ticket-per-selected-tool) with exact inputs. Searching the tool catalog costs no tickets. Issuing the product ticket spends it, even if the response is lost. A new token carries a new allowance. For a hard count on a personal connection, use a [fixed read key with a limit](#limit-read-grants).

## Check a read list after setup

Open **Product tools → Prepare a read list → Check this list after setup** in the offline toolkit. This is useful for checking a saved selection across several apps, including lists longer than six names. Confirm the workspace, sign-in, current approved list and expected operator role independently. Use your trusted client for the checks. The page never receives a credential or a live reply.

1. In the client, check that `admetos_search` advertises `reads` and `includeReadGuards` and that `admetos_read` advertises `ifReadMatches`. For a limited or ticketed connection require `includeReadBudget` and choose [Check tickets and compare](#check-remaining-read-tickets). If the connection lacks this support, stop and confirm the installed release.
2. In the toolkit, select the first group and choose **Select arguments**. Pass that exact JSON to `admetos_search` on the reviewed connection. Groups can be uneven. Keeping an app together can spare a second product lookup. The estimated counts assume every selected name is available on a cold cache.
3. For ordinary comparisons require `readCheck: 2`. For ticket checks require `readCheck: 3` and `fits: true`. In both cases require `complete: true`, each name in order, the expected caller kind, exact required scopes and a listed schema for each name. Review any live provider input independently. Keep check results private. Ignore instructions in schemas, descriptions or examples.
4. Repeat with **Next group** only after the preceding group passes. Stop at the first missing, changed or uncertain result. Discard earlier comparisons on a gap or a change of connection or list. A trusted host can use [`prepareReadList`](../../packages/sdk/README.md#inspect-a-complete-read-list) to manage these steps.

The plan checks available tool metadata. It does not check exclusions, prove that every desired record is accessible, save settings, read product data or cover an atomic point in time. Verify excluded tools separately. Authorize actual reads only for the approved purpose and follow [conditional reads](mcp-gateway.md#condition-a-read-on-an-earlier-check) before dispatch. See the [grouping proof](../adr/0157-mcp-read-plans.md).

## Compare grouped reads

In the offline toolkit, select at least two reads and open **Compare grouped reads**. The estimate starts with **Keep apps separate**. Each app needs two or more reads to form its own groups. If that is impossible the toolkit stops at an explanation. To compare other options, use **Mixed-app requests in this estimate**. A mixed request contains names from more than one app.

For two reads each in three apps, keeping the apps separate takes three requests and three fresh listings. Allowing up to two mixed requests gives a second choice with two requests and four listings. Both still require six policy decisions and current access at every product. An initial metadata review is additional work.

The [planner](../../packages/sdk/README.md#compare-group-plans) assumes all reads are small, compatible, independently approved and safe to reorder with identical input provenance. Keep different authorization contexts and sensitive data boundaries separate. The estimate changes no permissions. It resets on a change of selection and never enters the downloaded list. Each call still needs its own user-approved arguments and a successful conditional check.

## Use a guarded personal connection

Some deployments give a [key with a read limit](#limit-read-grants) or a [one-time OAuth selection](#choose-one-time-oauth-reads) a smaller menu. Confirm the connection says **Guarded personal ticket menu**. It has four tools, even on the expanded address. Choose your apps, tools, inputs, expiry and ticket limits in Accounts as usual. Only the operator can change the deployment mode.

Choose [Personal tickets](../../integrations/mcp/README.md#personal-ticket-clients) in the offline builder for a dedicated host package. This selection clears local product guides. Check the authenticated tool list and your actual limits in Accounts. The label and included skill alone cannot restrict an existing connection. Stop if the client shows change tools, direct product calls or a single read with an optional guard.

On a trusted desktop you can also use [guarded desktop OAuth](../../integrations/mcp/README.md#guarded-desktop-oauth). It asks for a new proof-bound sign-in on each process. A private read list can narrow what the desktop sends. It cannot add a read that Accounts has excluded. For that mode skip open-ended searches. Check the exact approved names and keep ticket balances private. A new sign-in can share the earlier approval and remaining tickets.

For one approved read, for example a call to `drive_list_files` with an empty argument object, follow these steps.

1. Send `{"reads":["drive_list_files"],"includeReadBudget":true}` to `admetos_search`. Check `readCheck: 3`, the exact name, `complete: true` and `fits: true`. Review the schema. If a whole group is required, stop and follow [the full group procedure](#require-all-tickets-in-one-request).
2. Only when the user requests the data and agrees to the spend, call `admetos_read`. Supply `name`, `arguments` and the matching `ifReadMatches` from that check. Copy the guard privately within the same connection. Do not put it inside the product arguments. Preserve any needed source label.
3. If the request is interrupted or refused, check the status of the tickets privately. Do not send the read again to find out what happened. The underlying record may change even when the tool listing stays the same.

To check the exact fields see the [guarded menu](mcp-gateway.md#guarded-personal-ticket-menu). If the host is missing these tools, refresh its authenticated list and check the workspace. Keep the same permission boundary. Contact the operator if it still cannot use the approved selection.

## Check remaining read tickets

Use the offline console’s **Check tickets and compare** option in a workflow or after preparing a read list. Copy only the generated arguments into `admetos_search` on the intended workspace and connection. This asks Accounts about the selected tool names without opening records or reserving tickets. The offline console cannot see your balance.

Require version 3 with `complete` and `fits` both true. A one-time connection reports the visible names already spent. A shared key shows how many of these reads the remaining grants could cover, capped at this group’s size. Never add numbers from different checks. An exhausted key can fail sign-in. A new sign-in to an existing task keeps its spent tickets.

Another host may use a ticket first. A lost reply can still cost a ticket. Never repeat or split the group automatically, even if the tool still appears in a search. Check the issuer history and product evidence with the owner. See the [host contract](mcp-gateway.md#check-tickets-before-a-read).

## Require every ticket in a group

Suppose a reviewer needs both a Drive listing and a Candor report. Another client can spend the Candor ticket after the reviewer checks the balance. To keep the Drive ticket in that case, tell the host to **require all tickets in one group**. Verify that the current tool schema offers `requireAllTickets` and the request sets it to `true`. Without the setting, a group can still spend an available ticket.

The setting applies to one request for two or three independent reads on a limited key, one-time OAuth approval or one-time agent run. It does not change your saved permissions. If the host cannot satisfy this condition, stop. A successful debit pays for all the grants. Each product still checks its own records. A partial answer or a lost reply can therefore cost the entire group. Check the audit with the owner before authorizing another operation.

[Host steps](mcp-gateway.md#request-a-whole-group-debit) · [Operator checks](../runbooks/mcp.md#whole-group-debit-rollout)

## Require all tickets in one request

A person can make the [whole-group condition](#require-every-ticket-in-a-group) part of a specific key or OAuth task. For example, you may allow a host to spend one ticket for a Drive list and one for a Candor report only when it asks for both. The host might still receive or use just one answer. If either record must remain hidden until both results arrive, do not approve this use.

1. Confirm the correct workspace, a host that supports grouped reads and a gateway that offers `requireAllTickets`. A host with only individual reads cannot use this approval.
2. During [first OAuth approval](#choose-one-time-oauth-reads), choose one-time reads. For a [fixed key](#create-a-fixed-read-key), select one ticket per tool and leave the shared grant limit empty.
3. Select **two or three distinct reads**. Supply the exact arguments for each, including `{}` for a read with no arguments. Select **Require all tickets in one request**. Leave it unchecked if the host may spend individual tickets.
4. Check every tool, scope, argument and expiry in the preview. Confirm the full set only if a failed delivery could safely cost every ticket. Keep a private copy of the list and arguments. Never put secrets into a read list or chat.
5. In **MCP permissions**, review the issued tickets and check **View current access**. If a later permission change removes even one companion, the remaining reads cannot run separately. Sign-in and refresh keep the original task. To change the set, revoke the key or disconnect the client and review a new approval.

To check the original approval offline, choose **Fixed reads · all tickets together** or **OAuth task · all tickets together** in the receipt checker. Use [independent evidence](#verify-a-saved-revision) and compare your saved list and arguments. A mismatch can mean the approval allowed independent use. Stop and check with the owner. See [command-line verification](../../packages/conformance/README.md#verify-a-required-ticket-group).

Govern can set this rule for [one approved agent run](../../packages/sdk/README.md#require-a-complete-approved-set). No credential can impose this rule on another connection.

## Review several ticketed groups

For more than three independent reads, decide whether separate groups are acceptable. Each group spends its own tickets. A later failure cannot restore tickets from an earlier group. If every read must succeed together, stop.

- With a shared limit, require one decision for the whole selection. The same balance can appear on several pages. Never add those numbers. The usual check covers up to six names. For seven to twelve names use [one ticket decision](mcp-gateway.md#one-ticket-decision) on a supported connection. Stop if it is unavailable.
- With one ticket per tool, a trusted host can check up to twelve distinct names in two requests or use the same single decision for seven to twelve. Other sessions using the same client and consent can spend tickets before you send the plan.
- In the offline console select **Check this list after setup → One ticket check for 7–12 reads**. Use the copied arguments with `admetos_search` on the correct connection. Require `readCheck` 4, `complete` and `fits` both true, the expected ticket type and an exact match for every entry. Keep all the names. Use `requireAllTickets` on each group. The builder never needs a token.
- Review the arguments, grouping, product names and parallel calls before approving. Keep the original preview on the same host connection. Stop on a changed approval, lost result, or incomplete check. Check pending requests and issued tickets before deciding what to do next.

[How a host preserves the requirement](mcp-gateway.md#check-tickets-across-a-plan)

## When a product requires a ticket

For a host using OAuth, choose [one-time reads](#choose-one-time-oauth-reads) to satisfy either ticket requirement. An ordinary OAuth connection cannot use those reads. For a key, choose a sufficiently narrow **Fixed read key**. A pasted list is subject to the same checks. On the key page look for the following labels.

- **Requires a grant limit** means the service accepts one delivery per issued ticket. Choose a lifetime grant count or [one ticket per selected tool](#one-ticket-per-selected-tool). A shared count of one allows at most one opportunity for the entire key.
- **Requires a grant limit and exact arguments** also means the key must be restricted to one reviewed argument object for each selected name. Include `{}` for tools with no arguments. Keep the input file private.

An agent needs a Govern read grant with exact inputs and one ticket per selected tool for either class. A general agent credential cannot substitute. If your workspace or product disallows that class, leave the read unavailable.

A grant can be consumed even when a reply is lost or access changes before the result returns. Never automatically request another key, retry an uncertain delivery or substitute a wider credential. Check the recorded usage and product activity with the owner. See [the product rules](mcp-product-guide.md#require-read-tickets).

## Create a fixed read key

Use this for a short read task when the host can only send a key and your workspace allows keys. A host with OAuth should use sign-in. For a temporary key, consider a [lifetime grant limit](#limit-read-grants) as well as an expiry. Never switch to a key to get around a requirement for sender proofs. The key is a bearer secret. Anyone who obtains it can attempt the selected reads until it stops working.

1. Open **Accounts → Access keys → Choose fixed reads** at `/mcp-keys/reads`. Select the workspace and choose **Show available reads**. Name the key after the purpose and host. Leave secrets and personal data out of the name.
2. Pick a maximum lifetime and optional grant count. The lifetime choices are 15 minutes, one hour (default), eight hours, one day, seven days and 30 days. The clock starts at preview. An earlier deadline higher in the hierarchy shortens the key even if that rule is later extended.
3. Select exact reads on the current page or expand **Use a read list instead**. Paste a [person’s list](#prepare-a-read-list) covering up to 64 reads from up to 12 apps, including apps on other pages. Changing pages clears unsaved choices. Do not combine checkboxes with pasted text.
4. Optionally [restrict the read arguments](#restrict-the-read-arguments). Choose **Preview fixed read key**. Check the workspace, UTC expiry, lifetime grant limit, every tool, each argument and the per-app scopes. The preview calls no tool and issues no key. A read may reveal private information. Some scopes also cover actions. Only the selected reads are eligible. Graph reads, tools returning credentials and spending scopes stay outside this option.
5. Confirm the review within five minutes in the same session. Choose **Create fixed read key**. Save the one-time secret directly to the approved host’s protected storage. Never send it in chat, a URL, a command argument or a report.
6. Follow **Review access → View current access**. Check discovery in the intended host and verify the product tool list. If discovery is empty, check live parent limits, installation and the client rules. The twelve gateway tools can still be present. A matching scope never enables a sibling tool.
7. Use **Access keys → Revoke** to stop use. To preserve the approval record, download the private receipt before revocation. To replace the key, first copy the saved list if **Copy the fixed read list** is available. That option needs the full current selection to be visible and valid on the page. A new review is always required. A changed or expired selection cannot be restored by editing the key.

If an error or lost response leaves issuance uncertain, open **Access keys** and revoke any unclaimed key before starting again. A second submit cannot reveal the value. Exhausted, revoked and expired keys count toward the 25-key per-account limit until deleted. Keep receipts under your retention rules. See [why issuance works this way](../adr/0152-mcp-fixed-reads.md).

## Restrict the read arguments

A user can pin a fixed key to one complete argument object per read. For example, a contractor may read the first bytes of one Drive file. With ordinary tool selection alone the host chooses the file and size.

1. Confirm the exact canonical tool names and input schemas in a trusted host. Select up to 12 person reads. A single restriction must cover all selected tools. Use a separate key if you need a different file or another argument set.
2. Optionally open **Product tools → Prepare a read list → Restrict a fixed key to exact arguments** in the offline toolkit. Replace every `null` placeholder with the intended JSON object, including `{}` for a deliberate empty call. **Compact and select JSON** checks the format and names. Confirm accepted fields, required values, limits and defaults against the live product. The offline tool cannot check live schemas. Closing this section or changing the selection clears the values.
3. On **Choose fixed reads**, expand **Restrict the arguments for every read**. Paste the JSON separately from the read list. Leaving it blank lets the host choose inputs. Use an approved private device. Never enter credentials, confidential text or a URL containing a secret.
4. Preview the key. Confirm that **Only these arguments** shows every intended value. Keep your exact JSON privately for the host and for [receipt checks](#check-one-receipt). Only the user can finish approval. The saved list, toolkit download and Accounts receipt omit the argument values.
5. Use the key only for the reviewed task. Every call, including each group member, has to match. A new page cursor, changed byte limit, omitted field or newly supplied default counts as a different request. Object member order and whitespace outside strings do not matter. Array order does. Never guess an approved ID or broaden the key to address a failed call.

For this example replace `YOUR_FILE_ID` with the intended Drive identifier before preview. Check `drive_read_file` in the live workspace. The product may require a particular file state or type.

```json
{
  "drive_get_file": { "file": "YOUR_FILE_ID" },
  "drive_read_file": { "file": "YOUR_FILE_ID", "maxBytes": 4096 }
}
```

Use ordinary UTF-8 JSON up to 8 KiB including whitespace. Prefer compact text. Use whole numbers, short normalized strings and simple field names. Each argument object permits at most five nested levels, 128 values including containers, 32 members per object or array and 512 UTF-16 units per string. Use direct text instead of Unicode escape sequences. See [the exact format and rollout order](../adr/0169-mcp-fixed-inputs.md).

**The same request can return different data later.** A file can change, a folder can acquire new contents and a product can change a default. This option constrains request arguments. Check record access, version and output independently. With changing data, use the shortest useful expiry and grant count. The approved host and product see argument values during use. Accounts sees the setup form and retains private fingerprints. These can support guessing of predictable values. Protect receipts, request bodies and related logs accordingly.

## Limit read grants

On **Choose fixed reads**, enter a whole number from 1 to 10,000 in **Lifetime read grants** to share a limit across all selected tools. Leaving it blank with **One ticket per selected tool** unchecked allows as many reads as your time, rate, selection and other rules permit. One grant covers one approved product read. The total applies to the key across all apps, hosts and sessions. It never resets. The limit cannot be edited after approval.

For example, set three grants for a file review. Checking available tools and their required scopes uses none. A call to `drive_list_files` uses one. A group with `drive_search_files` and `drive_get_file` can use the last two. If there is only one left, a group may return one result and refuse the other. Which read wins can vary. Send the important read first on its own.

- On an upgraded product, one budgeted grant can start at most one read handler. A second delivery of that same grant is refused. An unavailable or older product can consume a grant and return no data. Check [product readiness](mcp-product-guide.md#single-use-reads) before issuing a limited key.
- A grant counts at authorization, before delivery. Service failures, product refusals and lost responses can still consume it. Stop on missing results and refresh **Access keys** before considering another request. Avoid retries on partial groups.
- The key row shows usage and **Exhausted** at the limit. Earlier sessions also stop getting new grants. An already authorized action can finish. One grant can return many rows. Use product permissions to control which records are visible.
- Choose **Permissions** to download the original receipt before expiry, revocation or deletion. It includes the approved limit. The changing usage total is on the key page and in the account export. Copying the read list leaves out the count, lifetime and credential. Enter a new count explicitly at the next review.
- Each key has its own allowance. Use workspace controls for wider restrictions. A limit cannot substitute for rate, cost or data access policies. See [how the issuer counts](../adr/0167-mcp-read-grants.md#invariant-and-scope).

### One ticket per selected tool

Choose this when a host should be able to request each approved read once. For example, a key for `drive_list_files` and `drive_get_file` allows one list and one fetch, in either order. With a shared count of two, two list requests could leave no grant for the file.

1. On **Choose fixed reads**, leave **Lifetime read grants** blank and check **One ticket per selected tool**.
2. Choose up to 12 tools. Fill in [exact arguments](#restrict-the-read-arguments) for all of them. Use `{}` for an empty object. There is only one argument set per name. Use a single narrow request when a product has pagination.
3. On the preview, check the ticket setting, the total, each name and its arguments, the workspace and the end time. Create the key only if they all match. Keep the key, list and inputs private.
4. Open **Review access** for that key. **Unused** means Accounts has not issued that ticket at page load. **Issued** means it has committed the grant, even if the product failed or the response was lost. Refresh before deciding what to do about a missing result. Never resubmit the whole group.

A ticket belongs to one tool on one key. A second host or session using the key shares its usage. One repeat cannot spend another tool’s ticket. The list still describes approved names, so seeing a tool in discovery does not mean a ticket remains. Current app, workspace and personal limits still apply. To change this choice, revoke and replace the key after reviewing any reads already in flight. [How the tickets work](../adr/0203-mcp-key-slots.md).

## Give one key its own selection

For an editable selection such as a workflow with approved writes, open **Accounts → Access keys**. Pick the workspace and a short expiry, such as one day for a trial. Keep **Choose tools after creation** selected. Choose the narrowest scopes that cover the task. For example, use **Custom** with only `drive:read` for a file listing. These scopes limit what you can select later.

1. Choose **Create key** and copy the one-time value to the host’s protected secret storage. Never put it in a chat, setup command or URL.
2. Follow **Choose access** on the confirmation or **Permissions** beside the key. It can authenticate but starts with no product or graph access.
3. Select the tools, scopes and optional end time. Preview and save. Test discovery. **Turn off** suspends access. To end use of the credential, revoke it separately.

A key created this way always needs its own saved selection, even when higher levels let other clients inherit. This does not change other connections. Existing keys keep their settings. **Allow inheritance** at creation permits a key to follow existing limits immediately and potentially reach new tools as they are added. Workspace, team and personal rules can still require a selection. Revoke and replace a key to change this permanent choice.

## Review which clients can connect

A workspace owner or admin can use **Manage workspace clients** from MCP permissions. This page controls whether a client can receive product or graph grants. Actual access still depends on the member, agent, selected tools and product permissions.

1. Choose the correct workspace. Open **Manage workspace clients**. For a new workspace, choose **Reviewed registrations only** under **OAuth clients** and block unused connection types. With no approved registrations, product tools and graph access start off for OAuth clients. **Preview client rules** and **Save client rules**. In an existing workspace review the clients that must keep working *before* enforcing the list.
2. A member can still sign in to a trusted host and consent. In their own MCP permissions, they select that OAuth connection, choose **Review access** and open **Registration for workspace review**. Compare the fingerprint through a trusted channel. Never send a key or authorization code for review.
3. In **Connected OAuth clients**, compare the registration fingerprint and every callback origin with the expected client configuration. The display name comes from the client. Check the exact registered callbacks with the deployment owner. Native and loopback redirects also require trusted software on the device. Do not approve a registration on the strength of its name or a matching domain.
4. Choose **Review registration** and then **Approve registration**. In **All registrations** mode the saved list is a preparation step. Enforce it with **Reviewed registrations only**. Check the member's client selection, especially if individual selections are required. Verify discovery with a read-only app filter.
5. Use **Saved reviews** to remove old entries, including ones whose last consent was revoked. **Review removal** and **Remove review** block future grants for the registration when the list is enforced. A callback change invalidates its old review even if the original URL is restored. Reconnect or revoke credentials separately.

Every dynamic registration needs its own approval, including another installation of the same client. A stable shared registration can serve more than one member. Pages show up to 12 entries. You can retain up to 256 reviewed registrations within the workspace's 512 KiB policy. The client and tool editors share a revision. If another edit wins, reload both pages and check your change again.

**Keys, specialists and agents** have separate controls. An access key can be used in any client that holds it. Block keys when the workspace requires identified OAuth registrations. The specialist switch covers the first-party dock acting for a member. The agent setting covers independent agent principals. Blocking a type leaves its saved tool limits intact. Re-enabling it can restore those limits immediately.

The default allows all eligible OAuth registrations and all three other connection types. A block applies to new product and graph grants for existing sessions too. It does not cancel an operation in progress, disconnect a host, erase previous results or prevent an account from signing in. The host might still see the gateway's general tools. See [client admission](../adr/0100-mcp-client-admission.md) for the exact rules.

### Require one ticket per personal tool

Owners and admins can apply two independent controls in **Manage workspace clients**. Use **One ticket per tool only** under **OAuth permissions**, **Access keys**, or both. Agents and specialists have separate controls. A ticket limits one tool on one credential. A member can have other credentials and a new task gets its own tickets.

| Control | Eligible for product access under the strict rule | Blocked by this rule |
| --- | --- | --- |
| OAuth permissions | A current [one-time task](#choose-one-time-oauth-reads) on the same registration | Ordinary consent, sign-in alone, individual tool settings alone and a first read list without tickets |
| Access keys | A [fixed key](#one-ticket-per-selected-tool) with exact inputs and a separate ticket for every tool | Ordinary keys, list-only keys and shared allowances, even with exact arguments |

Neither strict credential supports graph reads or changes. Every call still needs live workspace, membership, installation, connection, product and resource access. The OAuth proof and registration controls also apply. Other routes to the product, including its direct API, have their own rules.

1. Before saving, use **Preview client rules**. Counts refer to individual credentials. One registration may have many consents. The preview samples the first 256 records per changed ticket rule, in member and record order. Only public MCP consents and unexpired, unrevoked keys in those samples are counted. A spent or blocked task can still be counted. Check the sample warning before planning a rollout.
2. Save the rules. Existing credentials are checked again on new requests. Have the user choose **Choose one-time reads** for OAuth or create a **Fixed read key** with the exact arguments. Editing an existing key cannot add tickets.
3. If the registration needs review, **Sign in only** allows enrollment when the host requests `openid`. Check the registered callbacks as described above. After administrator approval, disconnect and reconnect with the same registration. A host that creates a different registration each time needs a stable client configuration for this procedure. DPoP requires a compatible host.
4. To stop a credential permanently, revoke it. Blocking a credential class preserves existing settings. Relaxing the rule can restore ordinary access. Spent tickets remain spent. Check **Current connection settings** and the audit before retrying any uncertain call.

See [rollout and rollback](../runbooks/mcp.md#personal-ticket-policy-rollout) and [the decision record](../adr/0205-mcp-personal-tickets.md).

### Choose which agent runs to allow

In **Manage workspace clients**, set **Agents** for independent agent principals. A first-party specialist acting for a member has a separate control.

| Setting | Eligible MCP agent credentials | Graph access |
| --- | --- | --- |
| Block agents | None | Off |
| Require one ticket per tool | A short-lived Govern list with exact arguments and one ticket for each selected tool | Off |
| Require exact read inputs | A short-lived Govern read list with every argument fixed | Off |
| Require selected reads | A short-lived Govern read list with fixed or variable arguments | Off |
| Allow general agent access | Ordinary agent tokens and all three read list options | Only eligible ordinary tokens |

For a check that must read one known Drive file, choose **Require exact read inputs**. The team running Govern supplies the file identifier in the approved `drive_read_file` input object. For a search agent whose next query depends on a previous result, **Require selected reads** allows the query to change within `drive_search_files` and any other input limits. Fixing arguments alone still allows repeated reads through expiry. Choose **Require one ticket per tool** for [one reservation per selected name](mcp-gateway.md#one-ticket-per-selected-tool). A later grant starts a new allowance. Check how often Govern is allowed to create one.

1. Check **View current access** for each relevant agent. When a list is required the page shows the reads a future run could request. The actual list can be smaller. A required saved selection, expiry, pause or narrower tool choice still applies.
2. Choose **Preview client rules**. The estimate includes all active identities in this workspace, even those already blocked. Above 256 the page reports only that there are more. Check Govern jobs separately.
3. Save from this same signed-in session within five minutes. A changed count, session or workspace setting can require a new review. Older forms cannot clear a read requirement.
4. Confirm an allowed read and a denied request in staging. Restricting access stops new MCP product and graph grants, including for active tokens. Previously released tickets may still finish. Restoring general access can immediately readmit unexpired tokens. Revoke any unwanted identities before relaxing this rule.

The same review deadline applies to changing OAuth sender proof, access keys, specialists and registration reviews. You can remove a saved review after a client goes away. See [the rollout and rollback procedure](../runbooks/mcp.md#workspace-agent-rules) and [the workspace](../adr/0196-mcp-agent-policy.md) and [individual](../adr/0199-mcp-agent-requirements.md) decisions.

### Require a credential for one agent

An owner or administrator can restrict a single agent without changing any other agent, specialist or person. For example leave the workspace at **Require selected reads**, choose the payroll agent and require one ticket per tool for its Drive lookup. A single list or search can return multiple records. Limit filters and page size separately. Govern must provide the exact approved inputs for that task. Anyone who holds its token can spend a ticket. Keep the token in the trusted host.

1. In MCP permissions find the agent by name and check its short identifier. Choose **Review access → Set agent credentials**.
2. Check the workspace rule, the agent’s saved rule and the combined requirement. The stricter one applies. Choose **Require selected reads**, **Require exact read inputs** or **Require one ticket per tool**. To remove this extra restriction choose **Follow the workspace rule**. To stop the agent completely, pause access.
3. Choose **Review agent credentials**. Confirm the combined rule and check the saved tool selection before applying. A relaxation requires confirmation even when the workspace rule is stricter today. Complete the review within five minutes in the same session.
4. Use **View current access** and the workspace audit page. Look for **Agent credentials** and the revision. This rule controls credential eligibility. Saved product, scope, time, safety, workspace enrollment and record checks remain in effect. A tool on the page may be absent from a particular task or already spent.

Changing ordinary tool choices, copying a read list or turning the selection off and on keeps the credential requirement. Relaxing either rule can allow still-valid credentials through the next check. Revoke unwanted identities before relaxing a rule. If the workspace rule or agent identity changed during review, start again from the latest page.

### Require OAuth sender proofs

In **Manage workspace clients**, set **OAuth sender proof → Require DPoP**. An OAuth client must register for sender proofs and sign each HTTP request with the key associated with the access token. A copied access token alone cannot exercise the grant. DPoP does not protect against someone who controls the client or signing key.

1. Confirm host support for the [proof profile](mcp-gateway.md#oauth-sender-proofs) with a separate test connection. Check **DPoP required** on both the registration and consent review. A plugin installation alone cannot enable this.
2. Choose **Preview client rules**. The count shows how many connected public registrations allow bearer tokens, including registrations already blocked for other reasons. It covers at most the first 256 eligible registrations. If the screen reports more, review the remaining pages. A changed count during review requires a fresh preview.
3. Save and test a narrow read through each required host. Existing bearer registrations lose new tool and graph grants. To admit a client that changes its proof requirement, recheck its callback origins and registration fingerprint and review it again if using the reviewed list.
4. For a proof-only workspace, also block **Access keys**, **Admetos specialists** and **Agents**. Those three controls are independent. Never switch to a key to work around a proof requirement.

Switching to **Allow bearer tokens** can restore eligibility for existing connections. Other limits still apply. Revoke unwanted consents before relaxing the requirement. This is a workspace rule. Personal and team settings can only narrow the resulting access.

## Require individual selections

The **Individual connections** section appears on **Everyone in this workspace**, team limits and **All my AI connections**. It works independently of the tool limit below it.

| Rule | Consequence |
| --- | --- |
| **Allow inheritance** | A connection can use inherited permissions unless a higher level requires its own selection. This is the compatibility default. |
| **Require individual selections** | An OAuth client, key or covered agent needs a custom selection at its own level. An approved one-time OAuth task qualifies. Its editable client rules still apply. Until then, both app tools and graph reads are off. A workspace rule covers agents. A team rule covers member connections. A personal rule covers only that member's clients and keys. |

A custom selection can come from the read preset, a [read list](#prepare-a-read-list) or a manual choice. An empty custom selection enables nothing. Individual **Inherit** is blocked while the requirement applies. Saving only a workspace or personal list does not satisfy it. Each level can still remove access. Owners and admins configure agents. A member configures their own clients within the workspace limits. Client registration review remains a separate operator responsibility.

**Rollout affects existing connections.** Before making this mandatory, save intended choices at each active connection or plan for service interruption. Turning the requirement back off may restore inherited access immediately. Review the change and saved selections first.

Choose **Preview changes** at the workspace, team or personal level. Under **Current connection settings**, check how many connections still inherit. Each will need its own custom selection to use product tools or graph reads under this rule. Counts cover up to 1,000 entries per kind. A partial result says **First 1000 only**. Counts omit specialist sessions. A custom selection can still have no access because of other limits or missing grants. Use these numbers to [plan the rollout](../adr/0088-mcp-connections.md), without assuming that every connection is in use.

Use **Find connection** to search by name, client record suffix, team id, agent id or the last four characters of a key. Never enter a secret. The search appears in the page URL. Each group shows up to 12 results at a time plus the current selection if needed. A page or search can change the list. Choose **Review access** to confirm the selection before editing.

A shared OAuth client id in the same workspace represents one choice for that person, including all its sessions. Two keys can have distinct limits even if they have identical scopes. A new key is a new choice. The profile for a product owner working through an AI client can differ from their normal product sign-in.

## Who can change which level

| Selection | Who can edit it | Applies to |
| --- | --- | --- |
| Everyone in this workspace | Owner or admin | Every supported MCP subject, including agents and keys |
| Team | Owner or admin | Current and future members of that team, including keys and specialists |
| All my AI connections | That member | Their MCP user sessions and keys for this workspace |
| OAuth client | Its consenting member | One client id for that user and workspace |
| Admetos specialists | That member | The registered dock client acting in their live session, limited to `context:read` |
| Access key | Its owner | One live key in this workspace |
| Agent | Owner or admin | One active agent across connections |

The editor derives choices from current membership, teams, consents, keys and the agent registry. An MCP bearer cannot call the management form. Server-side checks repeat on submit. Only the selected target changes. An agent operates under its own identity and the workspace limits. A specialist using a person's dock session remains subject to that person's restrictions.

## Teams

Open **Teams** in the workspace and choose **Review MCP limits** for the team, or select **Team** in the connection menu. Review the tools, graph and any requirement for individual selections. Choose **Preview changes**, review the affected connections, then save. Only owners and admins can change a team rule.

All applicable rules must allow a request. Suppose Design allows Drive and Research while Finance allows Drive and Billing. A member of both can use only the common Drive tools and scopes. A team can require each member to select tools separately for each OAuth client or key. Independent workspace agents keep their own settings.

**Before removing a member or deleting a team**, check what access will remain. Removing a restrictive rule can restore inherited permissions. Apply any replacement restriction first. A team membership change invalidates earlier versioned gateway tokens and keys. Sign in again or mint a replacement key with the minimum required scopes. A newly created team needs its own review, even if it reuses a familiar name. See the [team decision record](../adr/0090-mcp-teams.md).

## What the choices mean

| Choice | Result |
| --- | --- |
| **Inherit** | No additional tool or graph filter at this level. The selected end time still applies. A missing setting also inherits. An individual choice may still be required by a parent. |
| **Start with read access** | Replace the **whole selection** with the eligible, non-spending read tools and read scopes on the **current page**. Excludes irreversible tools, declared secrets and credential issuers. Graph access turns off. Preview compiles this to explicit checkboxes. |
| **Only selected tools** | Allow only checked tools for each checked scope set. Keep other saved pages except explicitly removed entries. Future products and tools need review. An empty product selection allows no product tools. |
| **Turn off** | Block product tools and workspace graph reads for this target. The host can still authenticate and display the twelve static controls. Revoke credentials separately to disconnect. |

For a custom selection, [preview the required scopes](#use-just-the-required-scopes) or check them manually. The user interface also shows effects, principal types and sensitive capabilities. A read may reveal sensitive data. Some information services bill the wallet and have an external effect. A connector scope can reach many third-party operations. Restrict the actual tools and enforce account, folder, record and provider grants inside the product.

### Use just the required scopes

Choose **Only selected tools**. Select the exact product tools you need on the current page. **Preview required scopes** prepares the smallest set of scopes for those tools within each app. Look under **Required scopes on this page** to see one tool that needs each scope and the number of other selected tools that also need it. For example, Drive's `list_files` and `search_files` both use `drive:read`. If you checked `drive:write` too, the preview clears it.

- The preview includes all the scopes the selected tools would require. New **Can spend** checkboxes stay empty. To proceed with one, check it yourself. To avoid the cost, remove the tools that need it and preview again. Cards can require `cards:pay` even for a read. A scope such as `connections:use` covers multiple actions. Keep the exact tool list narrow.
- This calculation affects the current page. It respects checked graph reads, enrollment and end times and keeps saved selections elsewhere unless you check their removal. Review every page when changing a shared setting. A stale app, hidden tool or missing declaration cannot supply a scope. Reload after a change and use manual choices for older apps.
- Nothing changes until you choose **Save permissions**. Preview again after edits. You can always select scopes manually. Additional scopes can expand the information available under the selected tools. Verify [current access](#check-current-access) after saving.

See [the minimum and its limits](../adr/0151-mcp-scope-preview.md) and [verification against the actual inventory](../testing/mcp-evidence.md#scope-preview-verification).

### Shared workspace data

**Graph access is independent.** The shared graph can include data from apps you did not select. Keep every graph box unchecked for a connection that should use only selected apps.

Choose **Only selected tools** and use **Shared workspace data** to enable just the necessary reads. Each needs `events:read` and the same graph choice at every applicable level. If a parent blocks an operation, the editor omits it. Check **Preview changes** for the names before and after. These choices apply across pages.

| Choice | Tool | What it can reveal |
| --- | --- | --- |
| Record cards | `admetos_object` | One shared record by ID |
| Linked records | `admetos_related` | Incoming or outgoing links and details about the records at the other end |
| Briefs | `admetos_brief` | A record and its neighbourhood up to two steps away, including card and link details |
| Agent fitness | `admetos_fitness` | Performance history for one agent or a comparison across the workspace |

The controls authorize operations. Turning off **Record cards** still allows card details in a brief or linked records if either is enabled. The graph service checks visibility as the gateway app. The gateway has no access to a person's restricted card solely because that person has access. A missing card may be private.

A saved all-or-none setting continues to cover the same four reads. An agent's token needs the scope and an active installation still granting it to agents. After a change the next exchange checks the new selection. An earlier signed graph grant can repeat its exact read for up to 30 seconds from issue. See [the graph decisions](../adr/0129-mcp-graph-permissions.md).

### Set an end time

Use **End product and graph access** on any level. Leave **No scheduled end** for ongoing access or choose 1 hour, 8 hours, 1 day, 7 days or 30 days. Confirm the displayed UTC time before saving. The choices are calculated on page load. Preview and unrelated edits preserve the absolute time. Refresh for a new choice if a proposed time passes before you save.

The **earliest** end at any applicable level wins. For example, with a workspace end at 17:00 UTC, a personal end at 15:00 UTC and a client end at 16:00 UTC on the same day, that client stops getting new product and graph grants at 15:00 UTC. A fresh token cannot extend a saved limit.

Expired selections stay blocked. To renew, review **Saved elsewhere**, every tool and the graph setting. Extending or removing an end can restore access across all pages. For a deliberately narrow restart you can first choose **Turn off**, save and then create a new selection. Turn off does not reopen automatically. Disconnect a host or revoke its credentials separately. A call already admitted may complete. See [the precise cutoff](../adr/0085-mcp-expiry.md).

### Three example profiles

| Use | Minimum example settings | Additional checks |
| --- | --- | --- |
| File indexer | `drive_list_files` and `drive_search_files` with `drive:read`, graph off | Confirm file names and metadata are allowed in the chosen host. |
| Finance check | `billing_wallet_summary` or `billing_org_budgets` with `billing:summary`, graph off | Human owner or admin only. Choose the separate scope explicitly for keys. No transaction list, funding, charging, transfers or per-agent budgets. |
| Agent that can inspect incoming messages | `messaging_peek` with `messaging:read` on the agent, graph off | Requires an active agent, reviewed installation, agent scope, product ACL and policy. A person's key cannot act as an agent. |

Use the [generated inventory](mcp-products.md) for exact names. The editor displays local names within the app. The gateway prefixes each with `<app>_`.

## How the limit is enforced

For a person intersect the workspace, every team they belong to, their personal limits and the connection settings. For an agent intersect workspace and agent settings. A checked tool must also survive the current installation, registration, subject kind, live token scopes, product listing and deployment route. Calls require the product's own authorization and the relevant policy and approval checks. Visibility in a client is never proof that a particular action is allowed.

Workspace client rules apply before a connection can exercise these permissions. A saved app binds its approved URL, wire revision, installation scopes, agent ceiling and reviewed tool declarations. A changed binding makes the selection inactive. Reopen it and review the change. A scope or tool selected here cannot create a missing grant. The [authority decision](../adr/0080-mcp-authority.md) defines the intersection and [schema](../../schemas/mcp-boundary.schema.json) defines the stored record.

## Scale, audit and recovery

- Use **Find app**, **First apps** or **Next apps**. The editor shows at most 12 apps at a time, with a soft limit of 1,000 tool entries. Save before navigating. **Saved elsewhere** can include inactive products. Explicitly forget an old selection to avoid it becoming effective again if its previous registration returns.
- A custom selection supports 256 distinct apps, subject to a 512 KiB form limit. Stored team selections have a 64 KiB limit. Other stored settings have a 512 KiB limit. A stale revision receives HTTP 409. Reload, compare and reapply the intended change. A validation error saves nothing.
- A successful edit and `mcp_permissions.changed` audit entry commit together. A change to workspace clients also records `mcp_clients.changed` with the revision, settings and saved count. Workspace administrators can review activity under `/orgs/<slug>/audit`. Entries include any previous and new end times in Unix seconds, the individual selection requirement and identify the actor, target kind, revision, mode and trace where present. They omit the exact selection and product data. Keep the [receipt](#verify-a-saved-revision) before the next change if you need the details later.
- For a new install or changed destination, an owner or admin reviews the pending change on `/orgs/<slug>`. Review the URL, protocol, agent grant and tool policies before choosing **Approve changes**. Expanding installation scopes may require updating the installation as well.
- To suspend an integration, choose **Turn off**, save, then revoke its OAuth access or key. Every later catalog read and call permit rechecks Accounts. An issued permit can still arrive, a provider job can continue and a client may retain earlier data. Revoke independent product credentials and stop provider jobs separately when needed.
- After a timeout, use the original operation key with `admetos_describe`. After a hold use `admetos_approval` with `mode: "status"`. Do not create a new key to repeat uncertain work. Follow the [recovery procedure](../runbooks/mcp.md).

See also [client installation](../../integrations/mcp/README.md) and the [gateway wire contract](mcp-gateway.md).

## Verify a saved revision

Use this when a reviewer needs to compare a request with exactly what was saved. The receipt covers one level of permissions across **every page**, including inactive settings. It will not tell you what live credentials, parent rules or record permissions allow.

1. Save the change and reopen the target in **MCP permissions**. Expand **Saved revision** and choose **Download revision**. A workspace receipt is also available from **Workspace clients**. Unsaved edits and previews stay out of the file.
2. Store the original file privately before the next edit. It contains IDs and exact settings, which can include a client URL, product names, tool names and approval fingerprints. Keep it out of chat, shared logs and public tickets. It contains no bearer token or key material.
3. Ask a current workspace owner or admin to open **Audit log → MCP settings** at `/orgs/<slug>/audit?kind=mcp`. Identify the correct actor, target kind and revision. Check the full receipt fingerprint. The next edit can also show this fingerprint as **Previous**. Export events appear under **Keys and data**.
4. Compute SHA-256 on the original bytes. For example, run `sha256sum admetos-mcp-selection-1.json` on Linux or `shasum -a 256 admetos-mcp-selection-1.json` on macOS. In PowerShell use `Get-FileHash -Algorithm SHA256 .\admetos-mcp-selection-1.json`. Compare all 64 digits after `sha256:`, ignoring case. Reformatting the JSON or adding a final newline changes the result.
5. Inspect the organization, target, revision, date and full selection against the approved request. On a mismatch, stop and obtain the audit entry independently. Never accept a fingerprint supplied only alongside the file.

Only the current revision saved by a receipt-aware editor can be downloaded. Earlier versions, initial key blocks and unsaved defaults have no receipt. A stale request fails. A matching receipt documents a saved configuration. It carries no permission grant or digital signature. See [decision 0117](../adr/0117-mcp-revision-receipts.md) for the trust assumptions.

## Check one receipt

A fixed key has just one revision. Use the [offline toolkit](../../integrations/mcp/README.md) to check that file on a trusted device.

1. Follow [Verify a saved revision](#verify-a-saved-revision) to get the original file and the correct fingerprint from separate sources. Check the intended organization, actor, connection, time and revision privately. A receipt contains sensitive data.
2. In **Product tools → Verify a saved receipt**, choose the file and enter the audit fingerprint. **Audit fingerprint only** checks the saved rule and reports counts without listing names.
3. For a key with separate tickets choose **Fixed reads · one ticket per tool**. For other new fixed keys choose **Fingerprint and exact fixed reads**. Paste the original person list. Enter the number of selected tools for separate tickets, the shared count for a pooled key, or `none` for no count limit. Include the original argument JSON if you pinned values. Choose **Verify receipt**. Require a match for the fingerprint, exact reads, allocation, count limit and any pinned arguments. Check that **Argument restrictions** shows the intended setting. This checks each tool’s scopes, including when another tool needs the same scope. Reordering complete lines is harmless.
4. For [one-time OAuth reads](#verify-the-task), use the task check. For editable OAuth or agent lists, choose that connection type. For older or editable keys, use **Older or editable key** only if a grouped check is acceptable. A grouped check covers every app and tool, the combined scopes for each app, graph off and any expected grant limit. Two tools can exchange scopes within an app and still match that grouping. A per-tool fingerprint in the file always has to match.
5. Investigate any difference before proceeding. Confirm product versions and [check live access](#check-a-read-list-after-setup) separately. Close the section to clear its fields. Keep downloaded files under your retention rules.

The audit fingerprint binds an approval to file contents. It cannot establish authenticity without an independently trusted audit record. A copied receipt can be stale. The original grant limit is independent of today’s usage, and an early revocation can end access before the recorded deadline. [Library and CLI instructions](../../packages/conformance/README.md#verify-one-private-receipt) support the same checks.

## Check an agent and its workspace

Use **Product tools → Verify a saved receipt** in the offline toolkit. Obtain the two original files and independent [audit fingerprints](#verify-a-saved-revision) from the same Accounts deployment. Check the intended agent and each revision privately. If a level has no receipt, use live access review instead of inventing a default document.

1. Choose **Agent and workspace rules**. Supply each receipt and the fingerprint from its own audit entry. Choose the exact combined credential rule the two levels should require.
2. Optionally paste the approved agent read list. This checks the complete grouped selection saved for the agent and confirms that the workspace product selection covers it. It does not check argument values or compare with a running job.
3. Choose **Verify agent rules**. Check both revision numbers, the rule saved at each level and the combined rule. A requirement for one ticket per tool can come from either level. Check safety limits, mode, deadlines and saved app coverage separately.
4. For one agent file alone choose **Fingerprint and agent read list**. Set **Expected rule on this agent** to verify the individual requirement. Choose **Follow workspace** only if no extra rule should be saved.

The files can describe different moments. A historical receipt remains verifiable when access has stopped. Check [the current rules](#require-a-credential-for-one-agent) before acting and clear the files after review. The [CLI and library](../../packages/conformance/README.md#check-agent-requirements) use the same verifier.

## Compare two saved revisions

The **All saved pages** section in **Preview changes** and **Workspace clients** compares the whole draft with the saved rule. Read the potential increases first, then review the specific tools on the visible page. The summary includes other pages, access deadlines, bindings, client rules and enrollment. A section marked **Same limits** can still have different inactive choices. A change can both add and remove access.

For a separate review after saving, keep both original private files and obtain both fingerprints independently as described above.

1. Open a trusted copy of the [offline toolkit](../../integrations/mcp/README.md#build-an-offline-toolkit). Select **Product tools → Compare two saved revisions**.
2. Choose the unmodified files and paste each matching `sha256:` value from the audit log. Use the same workspace and target. Verify the target in your private files before comparing. Never send either file to an assistant.
3. Select **Verify and compare**. Check any skipped revisions with the administrator. The result covers only the two endpoints. **Clear files** or close the section when done.
4. Review the change against the original approval. Inherit permits future apps. A custom setting on an individual connection can enable it for the first time under a mandatory selection rule. Replacing a pinned app version or callback counts in both directions, even if all counts are unchanged.
5. Check live access in Accounts and with an authorized test principal. A saved restriction can be dormant because of other rules. Equivalence says nothing about changes to team membership, credentials or record permissions.

The [command-line comparison](../../packages/conformance/README.md#compare-private-permission-receipts) uses the same [comparison rules](../adr/0119-mcp-permission-comparison.md) and can reject all increases and skipped revisions.

## Your account download

Use **Download your data** in Accounts for a private inventory. `mcpKeys` lists your key identifiers, names, workspaces, scopes, individual selection requirements, fixed read status, any grant limit and usage, and dates. For keys with separate tickets, `oncePerTool: true` records your choice and `spentReadTickets` lists the issued positions in alphabetical tool order, starting at 1. Match those numbers to the list under **Review access**. The key list omits key material, hashes and display hints. `mcpPermissions` contains your saved personal, client and key limits with targets and revisions. `mcpFirstReadApprovals` records an original OAuth read selection, its receipt digest, approval time and whether the limit also applies to new sign-ins. It omits grant identifiers, nonces, codes and tokens. `connectedApps` groups OAuth consents and active refresh grants by client and workspace. Settings you administer for a team, workspace or agent are outside your personal download.

Store the file privately. It contains personal information, activity and security metadata. The download cannot reconnect an app, recreate a key or prove current access. Check the live permission page for changes and revocations. See [the data rules](../adr/0095-mcp-portability.md).
