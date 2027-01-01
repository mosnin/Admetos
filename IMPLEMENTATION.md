# Admetos implementation and launch

**Goal** – A workspace member can find the right app, install an assistant, authorize one task, see what it can do, complete the work and withdraw access. An administrator can review both the app and the client before either receives permissions.

**Release state** – The public site, workspace and service interfaces are implemented in this branch. The downloadable Connect app runs twelve product actions and builds packages locally. Production sign-in, live workloads and external plugin availability require the release owners below. Keep new platform work paused until a first customer can complete the whole journey.

**Release decision** – Hold customer traffic until the first restricted workspace passes the [launch steps](#launch-in-this-order). Keep engineering focused on blockers to that journey. A GitHub push, generated ZIP or local walkthrough is not evidence of a production grant.

| Available from this release | Requires an operator or product owner |
| --- | --- |
| Open offline Connect, try a product action, inspect skills and build a client package. Browse the decision map in the offline toolkit. | Verify the client’s real OAuth callback and proof support, admit the client and confirm a scoped read and revocation. |
| Serve the static site, search the product directory and prepare a text draft locally. | Publish the site on its approved domain and release the workspace, identity, policy and data services together. |
| Exercise the shared product views, account forms and file review with local sample data. | Confirm a private save, deliberate share and withdrawal with authorized users in the target tenant. |

## What a customer can use

Start with [the public build](README.md#try-connect). Open `/connect/`, choose a client and inspect **View files and skills**. Use a real workspace slug from Accounts. To prepare packages without a network connection, save `/connect/admetos-connect.html`. Operators can save `/connect/admetos-toolkit.html` for the decision map and local verification. Keep both downloads in the same release as the site.

| Priority | Gap at the implementation handoff | What changed in the product | What proves it in production |
| --- | --- | --- | --- |
| P0 | Client packaging lived in developer tools. | The public site, offline Connect and signed-in AI connections use the same renderer. A user can open the manifest, inspect skills, copy or save direct settings, download the ZIP and compare its digest. | The target host accepts the intended package and shows the correct server. The new client signs in with the expected issuer and callback. |
| P0 | The workspace shell and several destinations relied on pending interfaces. | Home opens real activity and app destinations. Setup reviews name, optional agent and invitations. Apps lists actual installations and administrator choices. Drive, activity, integrations, members, billing, approvals and channels open their responsible services. | An empty workspace can add its first available app. A member sees permitted actions. A denied or unavailable service has a useful next step. |
| P0 | People could not follow one path from installation to restricted access. | Accounts offers workspace selection, app effect review, per-client and agent controls, expiring grants, input limits, one-time reads, policy comparison and withdrawal. The signed-in app checks for a workspace mismatch. | A real user approves an eligible read, checks the resulting tools, revokes it and sees the next new request refused. Confirm an unrelated workspace cannot access the record. |
| P0 | A product listing could be confused with an active connection. | The public directory distinguishes supported services from independent sites. Apps identifies installations. Product accounts, OAuth registrations, keys and agent grants are separate decisions. Operate and Company OS expose independent setup paths. | Each enabled service has a matching registration, listing, gateway route and approved installation. Independent product logins and destinations work. |
| P0 | A visitor could mistake a drop for a confirmed transfer or accept an invitation without reviewing its scope. | Drive requests now show the destination, expiry, file list and remove controls before sending. Accounts shows the invited identity, workspace, role and deadline. Recovery pages give people a safe return path. | The right user joins the selected workspace. A rejected or expired invitation grants no membership. A sender can remove one file, send the rest and see individual receipts. |
| P1 | A directory link did not let a customer start work. | Search for an action in Products, Apps or workspace search. Twelve product views have a first action. Nine produce reviewable text. The signed-in user can name and save that text privately in Drive. | Compare the reviewed text with the saved file. Verify another team member cannot see the file before a deliberate share. |
| P1 | Users needed tool names and manual instructions to combine apps. | Six task guides, 125 named actions, provider filtering, command search, direct links and read-list previews lead to the chosen task. The public handoff passes a reviewed task or tool ID. Prompts and read arguments stay out of login URLs. | A permitted task completes using only its required apps. A blocked, paid or uncertain action stops for review. |
| P1 | Critical journeys had unrelated visual systems. | [Apollo Design and Bencho](platform/docs/design/MAPPING.md) now cover the public site, app, access flows, Candor, MCP results and downloads. Sign-in and consent retain native forms. | Inspect a phone, keyboard and dark appearance in the actual host. Include refusal, expired access and recovery. |
| P1 | Support started with an engineering reference. | `/docs/` now has searchable answers linked to actual destinations. Search is local. Users can reach help from the workspace and Connect. | A first-time user can recover a missing permission without pasting a credential into chat. |

## Scope and ownership

The repository includes **eight built-in MCP services** with **125 catalog tools** across all grants. That breaks down into 55 reads, 38 writes, 22 external actions and 10 destructive actions. The gateway also has its own discovery and policy tools. Counts do not indicate what any particular connection can invoke. Current grants, role, application policy, provider access and deployment state decide that.

| Service | Customer entry | Access owner |
| --- | --- | --- |
| Billing | Wallet, ledger, limits and payment review | Workspace owner or admin, Billing |
| Candor | Evidence, trust editor, reviewer portal and questionnaires | Candor workspace and evidence owners |
| Cards | Personal or workspace card vault and grants in Accounts | Card holder or workspace manager |
| Collab | File and activity discussions, reactions and notifications | Underlying record and room membership |
| Connections | Integrations, grants, Slack channel selection and per-provider tool lists | Connected account owner and workspace rules |
| Drive | Files, folders, requests, recipient review and link revocation | File, workspace and share permissions |
| Messaging | Channel verification, routing, quiet hours and approval preferences | Verified account and selected workspace agent |
| Research | Research tools, app guide and handoff to Drive | Installed service, provider and applicable spending policy |

Research runs through the assistant. Some actions use the authoritative Accounts or product page. Independent repositories, provider consoles and vendor marketplaces have their own releases. A registry theme or a link does not deploy a different application.

## What the twelve product actions do

Find the action in `/products/`, in Apps or in the **Products** tab of offline Connect. Offline users can switch between products and client setup without losing a draft. Setup links from a product open a fresh copy with just the guide, task or tool selection. Copy the result or choose **Save text** before closing or reloading the tab. A public draft is never passed through sign-in. In Apps, a signed-in user with Drive can choose **Save to Drive**, review the workspace and file contents, and confirm a new private file. An existing team workspace uses **Only me**. A personal account uses its own Drive. The receipt opens the saved file. Sharing is a second, explicit action.

| Product | Start here | Result |
| --- | --- | --- |
| Company OS | Record a decision | Decision, rationale and owner. Independent MCP settings are available separately. |
| Operate | Draft a task | Scope, resources and requested result. An assignment still requires Operate. |
| Stored | Correct a memory | Previous wording, correction, source and optional review date. |
| TellMe | Start an interview | Four editable answers and their questions. |
| Chippi | Suggest a tour | A message with one or two proposed times and time zone. No booking or message is sent. |
| Scalar | Plan follow-ups | An ordered list of companies or aliases, dates and next actions. |
| Symbolic | Review a release | Personal checklist with evidence reference. Formal sign-off stays in Symbolic. |
| Marketer | Check a crop | Preview an image on this device. Save the headline, filename and crop as text. No artwork is uploaded. |
| Glove | Rehearse a demo | Manually advance three cues or play them at ten seconds per cue. Save the run sheet. |
| Govern | Review an action | See effect, scope and audience. Inspect the exact tool in Connect. |
| Cadre | Brief a worker | Review the read plan, copy instructions and open the matching task. |
| Clusters | Find an agent skill | Read or copy an included guide and add it to the selected client package. |

These actions run in Admetos. They do not change records in the independent products. The registry has no confirmed destination for Overkill Teams, Pipes or Podium. Keep their public links absent until a product owner confirms them. A registered or installed workspace app can still appear in its own tenant.

## Launch in this order

1. **Platform operations** – Confirm the target Cloudflare account, origins, TLS, recovery points and resource owners. Supply the 11 production D1 database IDs using environment-specific configuration. Keep preview databases separate. Apply the [existing migration order](platform/docs/runbooks/mcp.md#dependency-order) and verify the ledger. Keep production traffic closed.
2. **Identity owner** – Configure Accounts operator identities, signing and session secrets, verified mail sender, enabled sign-in providers and the correct issuer. Register Web and the MCP gateway as confidential clients. Bind Web `CLIENT_ID`, gateway `MCP_CLIENT_ID` and their secrets in the release environment. Check callback URLs, audiences, cookie scope and the real workspace selector.
3. **Product and policy owners** – Activate the data services, Accounts bindings and Govern policy connection. Review registrations and installations with the intended roles. Bind provider credentials only for approved integrations. Keep live payment actions disabled until the payment owner enables them. Follow the [enterprise deployment contract](platform/docs/runbooks/mcp.md#enterprise-deployment-contract).
4. **Release owner** – Publish the workspace Worker with its built assets. Publish the root static build with its headers and both downloads. Confirm the chosen domain, installer addresses, legal operator details, support mailbox and owner-approved policy text. An application build or Git push alone cannot establish these facts.
5. **Workspace owner** – Admit one restricted workspace. Start with a personal read, inspect current permissions, verify the matching receipt, then disconnect and confirm denial. Exercise a declined approval, an unavailable provider and a charged action preview without sending money. Confirm that no credential appears in browser logs or package contents.
6. **Client administrators** – Compare the specific ZIP with an independently trusted build. Validate or upload it in each approved host and verify registration, tool confirmation, cancellation and reconnection. Record which clients support DPoP and the ticket profile. Release hosts separately. Do not relax a workspace rule to make an incompatible host work.

**Hold the release** for a wrong workspace, a missing policy decision, an unexpected tool, an unreviewed callback, a failing revocation or an unexplained charge. Close the affected route, revoke exposed credentials, preserve the audit record and reconcile in-flight work at the provider. Revert to the last compatible Worker and static build using the [operator runbook](platform/docs/runbooks/mcp.md). Never repeat a write to find out if it succeeded.

## Local evidence and limits

- The root build from a clean tracked tree emitted 38 site routes plus two self-contained HTML downloads. Browser checks covered desktop, mobile, dark appearance, login handoffs and offline use. The five direct settings files saved from Connect matched their counterparts in the complete kit byte for byte.
- The public, offline and workspace views use the same action components. All twelve opened in offline Connect. Nine text downloads matched the public files and the corresponding Drive review in the local workspace byte for byte. Switching products kept the in-memory draft. No HTTP requests occurred during the offline draft and package walkthroughs. The other three selections opened the intended tool, task and app guide. A file receipt opened the saved file and the private list. Search by action worked from the directory and the workspace command menu.
- Seven client packages and the complete kit were generated locally for a sample workspace. The standard Drive and Collab selection included seven shared skills and both guides. A guarded Gemini package exposed the single ticket skill and the four guarded tools in its configuration.
- All 13 application Workers packaged through local Wrangler dry runs. The workspace, Accounts, Candor, gateway and embedded results view were checked through their existing builds and local surfaces. Browser walkthroughs of protected views used sample data. No real customer grants, messages, billable operations, production records or external reviews were created.
- Older checks that assert the removed visual design are outside this implementation pass. The old tuning panel is absent from the product. Remaining reference values live with historical fixtures. This handoff makes no claim of a new full-suite run, a production load result or external certification.

## Why these choices

| Choice | Reason |
| --- | --- |
| Share the renderer, isolate the client formats | The user sees the same settings that ship. Each host still receives its own supported layout. |
| Keep Accounts authoritative | A UI toggle, downloaded file or assistant cannot approve itself or bypass a membership check. |
| Carry only known navigation choices | A shared URL cannot inject an alternate issuer, custom server, credential or proposed tool input. |
| Distinguish discovery from execution | A tool search can explain impact and requirements without calling a product or spending money. |
| Require a fresh decision to save a draft | Sign-in URLs never carry the draft. The workspace checks the active identity before submitting. Drive controls the destination and any later sharing. A rehearsal, approval checklist or correction cannot update a separate product. |
| Keep the design source private | The public tree ships licensed Orbit adaptations and free MIT Bencho components. Restricted gallery files and commercial sources stay in the design repository. |
| Use the existing protocol and service contracts | Close the gap between available capabilities and usable screens before adding more platform surface. |

The [MCP decision map](platform/docs/mcp.md) covers decisions D1–D1964. [Application onboarding](platform/docs/specs/mcp-product-guide.md), [user permissions](platform/docs/specs/mcp-permissions.md), [package formats](platform/integrations/mcp/README.md) and [the product design standard](platform/docs/design/STANDARD.md) describe the maintained contracts.
