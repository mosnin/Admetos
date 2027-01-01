# Product build with Apollo Design

Admetos consumes `mosnin/apollo-design` at `00bdc7e274839dd0cff95ba7bc5956a25bcf8652`. Keep a separate private build checkout. Never commit its packages, compiled modules, fonts or sounds to the public Admetos repository.

## Prepare the build machine

Use Node 24, Corepack, Python 3.10+ and authenticated read access to the private repository. Run from the Admetos root. Use a fresh directory for the clone.

```sh
export APOLLO_DESIGN_DIR="$(dirname "$PWD")/apollo-design"
git clone https://github.com/mosnin/apollo-design.git "$APOLLO_DESIGN_DIR"
(
  cd "$APOLLO_DESIGN_DIR"
  git switch --detach 00bdc7e274839dd0cff95ba7bc5956a25bcf8652
  corepack pnpm install --frozen-lockfile
  corepack pnpm build:packages
  corepack pnpm lint
  git diff --exit-code HEAD
)
npm ci --ignore-scripts
(cd platform && corepack pnpm install --frozen-lockfile)
(cd platform/company && npm ci)
```

## Produce one release

```sh
npm run lint
(cd platform && node apollo/build.mjs typecheck)
npm run build
(cd platform && node apps/web/scripts/build-feedback.mjs)
(cd platform/apps/web && corepack pnpm build --base=/dashboard/)
```

| Surface | Output to ship | Apollo source inside the pinned checkout |
| --- | --- | --- |
| Public routes | `dist/` paired with the apex Worker | `apps/orbit/src/app/page.tsx`, `components/AppShell.tsx`, `components/Sidebar.tsx` and `components/docs` under `apps/orbit/src` |
| Account, consent, permissions and directory | `platform/apps/accounts/public/` with Accounts | `packages/orbit/screens/app-shell-floating.tsx`, `app-directory-clean.tsx`, `setup-guide-clean.tsx` and the form controls in `packages/ui` |
| Agent Cloud | `assets/company` inside those Accounts assets | `packages/orbit/screens/agent-board-clean.tsx`, `data-table-clean.tsx` and `apps/orbit/src/components/chart-recipes/workspace.tsx` |
| React dashboard | `platform/apps/web/dist/` with Web | `packages/orbit/screens`, `packages/orbit/src/components/ui/table.tsx` and `packages/orbit/bencho-pro/dot-loader.tsx` |

The build uses the showcase’s Babel and PostCSS configuration, its global stylesheet, fonts, sounds and `app/screens/[id]/preview.module.css`. The public example has hardcoded text. `site-copy.mjs` binds messages and destinations. The signed-in applications supply records, options and callbacks through the components’ public props. Form values, grants and session scope stay server-authoritative.

Use the [apex release instructions](../docs/signup-pilot.md) for traffic, identity bindings and rollback. Supply the entire static directories. A Worker bundle alone lacks the public assets. Use `pnpm build` without a base argument for a separate app origin. The hosted build needs the same private checkout or a prebuilt artifact from an authorized machine. Keep the Agent Cloud example outside production.
