# Admetos uses Apollo Design

The source of truth is [Apollo Design at 00bdc7e27483](https://github.com/mosnin/apollo-design/tree/00bdc7e274839dd0cff95ba7bc5956a25bcf8652). Read its [implementation rules](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/AGENTS.md) before changing a screen.

| Product surface | Apollo source | Admetos integration |
| --- | --- | --- |
| Files and folders | [Files](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/packages/orbit/screens/files.tsx) and [Folder](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/packages/orbit/screens/folder.tsx) | [Account data and actions](../apps/web/src/pages/files/orbit.tsx) |
| Library and search | AppShell and DataTable | [Library](../apps/web/src/pages/files/browser.tsx) |
| Workspace | AgentBoard and AppShellFloating | [Workspace](../company/src/company.tsx) |
| Account and sign-in | AppDirectory, AppShellFloating, InputOTP and fields | [Account controls](../apollo/accounts.tsx) |
| Public pages | [Homepage](https://github.com/mosnin/apollo-design/blob/00bdc7e274839dd0cff95ba7bc5956a25bcf8652/apps/orbit/src/app/page.tsx), Box, Text and navigation | [Site](../apollo/site.tsx) |

## Building the product

Follow the [private build and release steps](../apollo/README.md). The public site imports the original Apollo homepage and sidebar. Text and link destinations come from Admetos. The signed-in Files bundle reads the same revision through [Git archive](../apps/web/scripts/apollo.mjs). Neither build rewrites the checkout. Private sources and generated controls stay out of Git.

Supply account data and handlers through the original components. Keep defaults, motion, typography, icons, sounds and styles intact. Review the rendered screen against the Apollo example. Run `pnpm --filter @admetos/web lint:apollo` from `platform` with the shipped rules.

[Shared product guidance](https://chatgpt.com/space/page_8e9acb9067c4819185d4c5b0cd730a43)
