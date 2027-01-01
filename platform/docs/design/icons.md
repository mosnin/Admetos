# Apollo icons and marks

[Orbit standard](STANDARD.md) · [Product map](MAPPING.md)

The public renderer and React workspace use Lucide line icons. [Workspace exports](../../apps/web/src/components/icons.tsx) preserve labels used by file and integration controls. [Site navigation](../../packages/site-kit/src/nav.ts) uses semantic Lucide names. Native and sandboxed views use simple inline geometry, visible text and platform controls.

- Use a recognizable action with a visible label. Provide a precise accessible name on icon-only controls and hide decorative drawings from assistive technology.
- Use the current text color for functional icons. Pair color with a label for success, refusal, cost, external effects and irreversible actions. Size the button for touch even when the glyph is small.
- Keep addresses, client identity and workspace names readable next to a brand mark. A logo cannot establish whether the registration is trusted.
- Use [the bundled client marks](../../packages/site-kit/marks) only to identify their respective products. Keep their [license](../../packages/site-kit/marks/LICENSE.txt). Do not imply certification, sponsorship or marketplace acceptance.
- When a workspace has no brand asset, use a readable name and stable initials. Preserve saved agent colors when displaying the Orbit avatar. Keep icons local so consent and grant data never produce a third-party asset request.

The root build and workspace bundle require no icon service, license key, remote font or generated proprietary drawing set.
