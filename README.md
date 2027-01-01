# Admetos

[Implementation and launch status](IMPLEMENTATION.md) · [Workspace and services](platform/README.md) · [Global MCP](platform/docs/mcp.md) · [Apollo Design](platform/docs/design/STANDARD.md)

Admetos connects people and agents to the apps their workspace uses. The public site helps people choose a client. The signed-in workspace shows available apps, files, integrations, activity and spending. Accounts is where people approve or revoke access. Govern and the product that owns a record can refuse a call.

## Try Connect

Use Node.js 24 from this directory.

```sh
npm ci
npm run build
npm run preview
```

Open the local preview at `/connect/` or open `dist/connect/admetos-connect.html` in a browser. Use the slug shown in your account. Choose a client, open **View files and skills**, and check the destination before installing. **Direct setup** offers HTTP settings for clients without a plugin loader. Check the host supports the chosen format and your workspace's authentication requirements.

| Destination | What you can do |
| --- | --- |
| `/docs/` | Find setup steps, permission recovery and direct product destinations. The search runs locally. |
| `/products/` | Explore eight built-in services or search twelve product actions. Try “record a decision” or “rehearse a demo”. |
| `/connect/?view=tasks` | Choose a cross-app task. Review the steps, required apps and any cost, then add its guides to a client. |
| `/connect/?view=tools` | Filter 125 catalog entries by app, service and effect. Prepare a restricted read list for review in Accounts. |
| `dist/connect/admetos-connect.html` | Use **Products** to work on any of the twelve actions offline. Use **Connect** to inspect and download a client or the complete kit. |
| `dist/connect/admetos-toolkit.html` | Operator tools for local package comparison, receipt review and the searchable decision map. Keep verification material private. |
| `app.admetos.org/apps` | Prepare a draft, review the account and text, then save a private file in Drive. Follow the receipt to share it separately. |
| `app.admetos.org/mcp` | Use the workspace from the authenticated session and review the installed apps. |
| `accounts.admetos.org/connect` | Choose a workspace, see current authorizations and remove a client. |

The last three destinations require deployed services. Public and offline drafts stay in the current tab. Save the text before closing or reloading. You can switch between offline products and Connect without losing a draft. Signing in opens a separate workspace. A package contains configuration and instructions. It cannot sign you in, register a provider or approve a tool. A client upload is separate from publishing to a vendor marketplace.

## Ship the product

- **Public site** – [render-site.mjs](scripts/render-site.mjs) generates the checked-in routes. Vite bundles [the public entry](src/site.ts), the shared [Connect UI](platform/apps/web/src/apollo/ConnectCenter.tsx) and lazy client assets. The build emits both single-file downloads. Ship `dist/` with the headers in [vercel.json](vercel.json) or [public/_headers](public/_headers).
- **Workspace** – [web](platform/apps/web) includes the React application and its session Worker. Build the app before packaging the Worker. The development scenarios do not run in a production build.
- **Identity and apps** – [Accounts](platform/apps/accounts) owns sign-in, installations, consent, limits and revocation. [Candor](platform/apps/candor) owns its evidence and reviewer pages. [MCP](platform/apps/mcp) exposes approved capabilities for each workspace.
- **Launch** – follow the [product handoff](IMPLEMENTATION.md) and [release runbook](platform/docs/runbooks/mcp.md). The repository contains intentionally unfilled deployment identifiers. Supply them in the release environment. Keep credentials out of Git and client configuration.
- **Add an application** – use the [product guide](platform/docs/specs/mcp-product-guide.md), [manifest](platform/docs/specs/app-manifest.md) and [surface mapping](platform/docs/design/MAPPING.md). A catalog entry alone cannot authorize an application.

The public build uses the repository's `admetos.org` site origin. The company metadata also lists `admetos.si`. Verify ownership, canonical routing, redirects and the live issuer before launch. No DNS operation is part of the build.
