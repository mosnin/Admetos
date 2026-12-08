# Icons in the Admetos ecosystem: Jiggicons

One rule for every Admetos product. A product's own written rules still win where they are stricter
(Operate: no decorative icons; aidemo: no icons on buttons; Cadre: monochrome tokens; Podium: radii).

## 1. Source

- Every icon in every product UI (web, Electron, Expo, marketing sites, emails rendered as UI) is a
  Jiggicon. Swap one for one: never add an icon where there was none, never keep a second icon set.
- Use the shared map of old icon names to Jiggicons ids, so one concept is the same icon in every
  product. A concept not in the map: search with the CLI (`npx jiggicons search <words>`), pick the
  plainest id, and add it to the map.
- Runtime: `jiggicons-react` (web, Electron), `jiggicons-react-native` (Expo), `jiggicons` with
  `<jigg-icon>` or `--format svg` on Astro and static pages.
- Not icons, so not swapped: product logos and marks (LogoMark, the lambda mark, squircle app marks),
  user avatars, charts. Third-party widgets that draw their own icons (Clerk, tldraw, Tiptap internals)
  stay as shipped.
- Vendor and brand logos (GitHub, Slack, OpenAI, Anthropic...) identify a company: use the Jiggicons
  brand icon if one exists; otherwise one `BrandLogo` component per repo holds the brand marks
  (simple-icons paths), and it is the only allowlisted exception.
- Spinners: use the Jiggicons loading icon from the map if it has one; otherwise the product's existing
  CSS spinner component. Never a separate icon library for it.

## 2. Banned everywhere

Sparkle and lightning icons are banned application wide, in every variant and in emoji:
- any icon whose id or name contains: sparkle, sparkles, magic, wand, star-burst used as "AI",
  lightning, zap, flash, thunder, bolt (and bot-sparkle, book-sparkle...).
- emoji and symbols in UI strings: the sparkles, high voltage, magic wand, glowing star and dizzy emoji.
- AI or agent concepts use `agents` or `bot` (or the product's agent avatar). "Fast", "instant",
  "quick action" get no icon, or `clock`/`timer` when time is the point. "Featured" or "favourite" uses a
  plain star only where it means rating/favourite, never as an AI or magic marker.

Each repo gets a guard (in its existing guard style: lint:arch, a guard test, or eslint) that fails on:
1. an import from any icon library other than the Jiggicons runtime or the repo's generated
   `components/jiggicons` folder (lucide-react, @tabler, @phosphor-icons, react-icons, @heroicons,
   @hugeicons, @radix-ui/react-icons, @expo/vector-icons, @keyline-icons, @remixicon), outside the one
   `BrandLogo` file;
2. a banned id or name from this section in the icon manifest or in an import;
3. the banned emoji in source files under app code.

In this repository the guard is `packages/site-kit/test/icons.guard.test.ts`, run by `pnpm test`. It
covers the site at the repository root as well as the platform.

## 3. Motion

The runtime already follows prefers-reduced-motion; add nothing of your own.
- Controls (buttons, links, menu items, tabs, nav rows, icon buttons): `animate="hover"` (the default).
  The icon must sit inside the control so hover and keyboard focus reach it.
- Dense repeated content (table cells, list-row glyphs, tree nodes, chips, badges, inline status dots,
  breadcrumbs): `animate="none"`.
- A state change the person caused or is waiting for (task completed, approval landed, copied, saved,
  connected, agent came online, upload finished): play once from code with a ref
  (`ref.current.play()`) when the state actually changes. Never on mount of a list.
- `animate="mount"` only for an empty state or a success screen where the icon is the subject.

## 4. Sound

Off unless the person directly caused a consequential action. On (`sound`) only for:
send (message, comment, reply), complete or check off a task, approve or deny, join or leave a call,
mute or unmute the mic, start or stop a recording, copy to clipboard, confirm a delete, publish or
submit a primary form, summon or run an agent.
Never on hover, focus, navigation, opening menus, filters, view switches, toggles of display,
anything an agent or another person did, or anything that repeats faster than once a second.
Every product that plays sounds gets one per-person "Sounds" setting (on by default) in the place the
product keeps personal preferences (Operate: a PERSONAL key; others: their settings/preferences);
off calls the runtime's `setVolume(0)`.

## 5. Variants and colour

- `outline` by default. `solid` for selected or active state (active nav row, toggled on, a set
  favourite). `duotone` only in empty states where the product already used two-tone art. `glass` and
  `tonal` only on surfaces the product has already sanctioned for glass art (Podium and Pipes art
  surfaces); nowhere else.
- Colour is `currentColor` from the product's tokens. Never a hex, never a fill prop.
- Size with the product's existing sizing classes (`size-4`, `size-5`), not new values.
- `title` only on icon-only controls (then it is the accessible name); otherwise none.

## 6. Public repositories (Admetos, Operate, Pipes, Scalar, Poggle, Marketer, Cadre, GunkHub, swarms, company-humans)

Paid Jiggicons drawings are licensed to the key holder and may never be committed to a public
repository or published in a package.
- Commit `jiggicons.icons.json` (`{ "dir", "runtime", "variants", "icons": [ids] }`) and
  `scripts/sync-jiggicons.mjs` (the same script in every repository).
- Gitignore the output folder. Run the script before dev, build, typecheck and test
  (`predev`/`prebuild`/`pretypecheck`/`pretest`, or the repo's equivalent, per app in a monorepo).
- With `JIGGICONS_LICENSE_KEY` set it fetches every icon; without it, free icons are real and paid
  ones render as a neutral placeholder square, so forks, contributors and keyless CI still build.
- Hosts need `JIGGICONS_LICENSE_KEY` as a build-time secret (never `NEXT_PUBLIC_`, never in client
  code).
- Pages that are committed as built HTML (this repository's site) reference icons by id only
  (`<jigg-icon name="...">`); the drawings are registered at build time from the gitignored folder,
  never written into a committed page.

Private repositories commit the generated components (`npx jiggicons add <ids> --dir <dir>`), and keep
a `jiggicons.icons.json` so they can be refetched.

## 7. The key

Never write the licence key anywhere: not in a file, a commit, a log, a test, an env file or a message.
Give it to the CLI through `JIGGICONS_LICENSE_KEY` in the environment of the build, or once with
`npx jiggicons login` on a maintainer's own machine.

## 8. Verify

Typecheck, lint, the repo's tests, the new guard, and a placeholder build without the key (public
repos). Screenshots at 390 and 1440, light and dark, of the most icon-dense screens, before and after,
including one hover state. Look at them.
