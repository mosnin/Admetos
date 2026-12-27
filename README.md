# Admetos

To build an application for the ecosystem, see the [Admetos application SDK](platform/docs/sdk/v1/README.md), [project creator](platform/docs/sdk/v1/project.md), [first read on existing data](platform/docs/sdk/v1/first-read.md) and [Field Notes quickstart](platform/docs/sdk/v1/quickstart.md). Code and package commands live in the independent `platform/` workspace.

## Website

Admetos content using the original P Wilms layouts and motion system.

Run `npm ci`, `npm run build`, then `npm run preview`.

`scripts/build-pages.py` generates all 27 routes from the source shell and Admetos content. Product and system data live in `content/`. The exact source stylesheet is `src/styles/site.css`; brand/content integration is isolated in `src/styles/admetos.css`. Do not append redesign overrides to the source stylesheet.

See `references/source-restoration.md` for source commit, page mapping and verification boundaries.

Repository: mosnin/Admetos. Branch: codex/admetos-pwilms.
Vercel project: admetos (prj_ItZbkeJvDilLZYjLU3TPMqiHRkZr).
Published site: https://admetos.vercel.app.
Custom-domain DNS must be verified independently.

Icons are Jiggicons (`platform/docs/design/icons.md`). Pages carry `<jigg-icon name>` only; `scripts/sync-jiggicons.mjs` builds the drawings into the gitignored `src/jiggicons/` from `jiggicons.icons.json` before `dev` and `build`. With `JIGGICONS_LICENSE_KEY` in the build environment the paid icons are fetched; without it they render as neutral placeholders and the site still builds.
