# Apollo surface map

[Design standard](STANDARD.md) · [Launch status](../../../IMPLEMENTATION.md) · [Component notices](../../apps/web/src/apollo/NOTICE.md)

The product below lives in this repository. A shared directory entry cannot replace a separate product's native UI. The site kit supplies a common catalog and theme to consumers, and those other deployments need to consume that release themselves.

| User journey | Implementation | What carries the decision |
| --- | --- | --- |
| Explore Admetos | [Page renderer](../../../scripts/render-site.mjs), [site styles](../../../src/site.css), [public entry](../../../src/site.ts) | Bencho image accordion with local editorial images, searchable help, category and name filtering, direct product links, independent server addresses and a developer illustration using ASCII Wake. |
| Choose an assistant | [Connect](../../apps/web/src/apollo/ConnectCenter.tsx), [package inspector](../../apps/web/src/apollo/PackageContents.tsx) | Orbit segments, Bencho label input and manual checklist. Same settings, skill text and server address in public, signed-in and offline use. |
| Plan the work | [Task guide](../../apps/web/src/apollo/TaskGuide.tsx), [tool directory](../../apps/web/src/apollo/ToolPicker.tsx) | Six reviewed cross-app plans, service filters, effects, eligible read lists and a Bencho context meter with one dot per selected tool. Missing installations take users to the app. |
| Enter a workspace | [Shell](../../apps/web/src/shell.tsx), [welcome](../../apps/web/src/pages/welcome.tsx), [search](../../apps/web/src/components/search-dialog.tsx) | Mobile Bencho dock, Orbit avatars, controlled inputs and liquid toggle, command search and a separate review before registering or inviting. |
| Manage work | [Home](../../apps/web/src/pages/home.tsx), [activity](../../apps/web/src/pages/work.tsx), [Drive](../../apps/web/src/pages/drive.tsx), [discussions](../../apps/web/src/components/discussion.tsx) | Events, deep links, file requests, upload progress, recipient review, revocation and Bencho reactions based on confirmed counts. |
| Review workspace access | [Apps](../../apps/web/src/pages/apps.tsx), [integrations](../../apps/web/src/pages/connections.tsx), [agents](../../apps/web/src/pages/agents.tsx), [members](../../apps/web/src/pages/org.tsx), [governance](../../apps/web/src/pages/governance.tsx) | Live service availability, role-specific controls and handoff to the accountable service. Separate login and MCP instructions for products with a declared independent server. |
| Inspect spending | [Billing](../../apps/web/src/pages/billing.tsx), [card vault](../../apps/accounts/src/cards.ts) | Bencho budget donut over the current ledger page, separate limits and usage, payment-review guidance and explicit card grants. |
| Sign in, install and authorize | [Native controls](../../apps/accounts/src/ui.ts), [Accounts pages](../../apps/accounts/src/pages.ts), [styles](../../apps/accounts/public/assets/accounts.css) | Script-free Orbit controls including a single accessible one-time-code field, per-workspace installation review, channel verification, routing and quiet hours. |
| Limit or remove access | [Workspace chooser](../../apps/accounts/src/connect-page.ts), [permissions](../../apps/accounts/src/mcp-permissions-page.ts), [client rules](../../apps/accounts/src/mcp-clients-page.ts) | Workspace-specific lists, human tool names, preview before save, current/proposed policy comparison and OAuth withdrawal. |
| Share evidence | [Candor](../../apps/candor/src/memberpages.ts), [trust editor](../../apps/candor/src/trust-editor.ts), [native Orbit styles](../../apps/candor/src/orbit.ts) | Native server forms, scoped reviewer portal, explicit metering, evidence selection and tenant branding. Styles use the page nonce. |
| Use MCP inside a client | [Embedded search](../../apps/mcp/view/search.html), [generated resource](../../apps/mcp/src/search-view.json) | Isolated results constrained by the MCP host. Keep the template and generated resource together. Product text stays untrusted. |
| Work offline | [Connect export](../../../scripts/export-connect.mjs), [operator console](../../integrations/mcp/console) | Browser-only packages, guide inspection, receipts and decision browsing. The host pages inline the needed roles and preserve their restrictive policies. |

## Bring an app into the product

1. Register its identity and approved capabilities through the [application onboarding guide](../specs/mcp-product-guide.md). Match actual scopes and effects. Keep independent product servers on their own origin and login.
2. Add the service's stable ID, display name and description to [the registry](../../packages/site-kit/ecosystem.json). Use the matching registered app ID, including for installation and deep links. Leave unconfirmed destinations absent.
3. Name each supported action in [the tool labels](../../packages/site-kit/tool-labels.json). Use a verb and an object. Retain the reviewed effect, exact name and audience in the UI. Never infer permissions from a label or guide.
4. Add a product-specific route only when the corresponding operation works for its intended user. Choose a useful entry point for a new tenant, an installed workspace and a user who cannot manage it. Style it with the shared components above.
5. Confirm the reviewed listing, published guide, package preview, first permitted task, refusal and withdrawal in the target environment. If any service or policy decision is unavailable, retain the refusal and show the owner of the next decision.
