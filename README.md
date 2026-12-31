# Admetos

To build an application for the ecosystem, see the [Admetos application SDK](platform/docs/sdk/v1/README.md), [project creator](platform/docs/sdk/v1/project.md), [first read on existing data](platform/docs/sdk/v1/first-read.md) and [Field Notes quickstart](platform/docs/sdk/v1/quickstart.md). Code and package commands live in the independent `platform/` workspace.

## Product release

The public site, Accounts and workspace share one brand directory and Apollo Design. `npm ci --ignore-scripts && npm run build` at the repository root builds the public pages in `dist/`. Use Node 22.12 or later and Python 3.10 or later. Run `npm run preview` to inspect them. `scripts/build-pages.py` writes the route documents and sitemap. Published article and legal text is in `content/published/`. Legal pages still carry review notices and placeholders pending approved copy.

`platform/apps/edge/src/apex.ts` serves this build as `ASSETS` on admetos.si. Run the Worker first. Sign-in, installation, consent and workspace operations stay with Accounts. Vercel builds only the public site. Its links to private pages go to the Admetos origin.

For the signed-in React applications, point `APOLLO_DESIGN_DIR` at a clean, separate clone of `mosnin/apollo-design` at `00bdc7e274839dd0cff95ba7bc5956a25bcf8652`. Install dependencies under `platform/` with `pnpm install --frozen-lockfile`. In `platform/apps/web` run `pnpm build --base=/dashboard/` for the same-origin dashboard. For Agent Cloud see [company](platform/company/README.md). Keep licensed source and local build outputs out of Git.

Accounts has its own native sign-in and dashboard, including the product directory and workspace picker. The web client needs a registered OAuth client and session vault before switching over. See [the apex release instructions](platform/docs/signup-pilot.md) for bindings and the release sequence.
