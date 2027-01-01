# Admetos uses Apollo Design

The source of truth is [Apollo Design at 00bdc7e27483](https://github.com/mosnin/apollo-design/tree/00bdc7e274839dd0cff95ba7bc5956a25bcf8652). Read its [implementation rules](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/AGENTS.md) before changing a screen.

| Product surface | Apollo source | Admetos integration |
| --- | --- | --- |
| Files and folders | [Files](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/packages/orbit/screens/files.tsx) and [Folder](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/packages/orbit/screens/folder.tsx) | [Account data and actions](../apps/web/src/pages/files/orbit.tsx) |
| Library and search | AppShell and DataTable | [Library](../apps/web/src/pages/files/browser.tsx) |
| Workspace | AgentActivity and AppShell | [Workspace](../company/src/workspace.tsx) |
| Account and sign-in | AppDirectory, AppShell, Dialog and fields | [Account controls](../apps/web/scripts/account-controls.tsx) |
| Public pages | [Homepage](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/apps/orbit/src/app/page.tsx), Box, Text and navigation | [Site](../../src/site.tsx) |

## Building the product

Use Node 24. Install dependencies with `pnpm install --frozen-lockfile` in `platform` and `npm ci` at the repository root. Keep the private Apollo clone beside the Admetos checkout or set `APOLLO_DESIGN_DIR` to its location. The [build](../apps/web/scripts/apollo.mjs) reads the pinned Git archive and leaves the checkout untouched. Private sources and generated controls stay out of Git.

Run `pnpm --filter @admetos/web build:dashboard` and `bash company/make.sh accounts` in `platform`, then `npm run build` at the root for the public site. Publish the generated fonts and sounds with each bundle.

Supply account data and handlers through the original components. Keep defaults, motion, typography, icons, sounds and styles intact. Review the rendered screen against the Apollo example. Run `pnpm --filter @admetos/web lint:apollo` from `platform` with the shipped rules.

[Shared product guidance](https://chatgpt.com/space/page_8e9acb9067c4819185d4c5b0cd730a43)
