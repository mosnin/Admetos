# Mapping each product onto the standard

How each Admetos product fills the roles in [STANDARD.md](STANDARD.md), the exceptions it keeps on
purpose, and where it currently violates the standard. Counts are source counts from a read of each repo
on 2026-12-08 (`.tsx` outside comments; they include marketing pages and fixtures, so each needs triage
before a fix). A repo agent applying the standard starts from its row here.

Column key: **surface** = `canvas` / `surface` / `surface-inset` / `fill`; **ink** = `ink` / `ink-2` /
`ink-3`; **tiers** = the ceilings for `radius-control` / `radius-surface` / `radius-sheet` (pill is full
everywhere).

## Summary

| Product | Repo | Surface | Ink | Accent / primary | Tiers | Type |
|---|---|---|---|---|---|---|
| Podium | `podium/apps/web` | `canvas` / `card` / `subtle` / `muted` | `foreground` / `muted-foreground` / `faint` | `accent` blue / `primary` ink pill | 8 / 14 / 20 | Inter, Geist Mono |
| Pipes | `Pipes` | Podium's names | Podium's names | Podium's | 8 / 14 / 20 | Podium's |
| Operate | `Clickup` | `--color-page` / `--color-card` / `.bento-tile` / `--color-muted` | `foreground` / `muted-foreground` / (none) | ink primary; lime is the active-row mark | 12 (`--ui-radius-control`) / 20 (`--ui-radius-card`) / 28 (`--radius-sheet`) | Space Grotesk over Instrument Sans |
| Scalar | `Sicarii` | `surface` / `background` / `surface-2` / `hover` | `foreground` / `fg-secondary` / `fg-tertiary` | `primary` baby blue fill, `--primary-ink` for words | 4 / 8 / 8 | 13px Twenty ramp |
| Cadre | `cadre` (`@cadre/ui-tokens`) | `background` / `card` / `muted` / `accent` | `foreground` / `muted-foreground` / (none) | `primary` ink (monochrome), `link` | from `--radius` 12 | system |
| Symbolic | `symbolic/apps/web` | `background` / `card` / (none) / `accent` | `foreground` / `muted-foreground` / (none) | `ring` focus; capsule action buttons | 10 / 12 / 16 | Geist, Geist Mono |
| stored | `agentwiki/web` (app only) | `background` / `card` / `muted` / `muted` | `foreground` / `muted-foreground` / (none) | blue `ring` and primary | from `--radius` 8 | product sans |
| Marketer | `autocontent/web` (app only) | shadcn `background` / `card` / `muted` / `accent` | shadcn | `primary`, `accent-blue` | from `--radius` 12 | product sans |
| Everest | `overkill-team/apps/web` | `dna.css` neutrals | `ink` / `ink-2` / `ink-3` | one violet accent | 8 / 14 / 20 | one typeface |
| company-os | `company-os-web` | `--surface*` | primary ink steps | `--accent` blue, `--action-fill` | 8 / 12 / 12 (inputs 10) | DESIGN_LANGUAGE ramp |
| Accounts | `Admetos/platform/apps/accounts` | `--color-background` / `--color-muted` / `--color-secondary` | `foreground` / `muted-foreground` | `--color-accent` violet | 4 to 6 / 12 / 12 | Inter, Inter Display |

All products: motion durations map through the kit's `--t-*` alias block in `transitions/ROLLOUT.md`;
state roles map to each product's `success` / `warning` / `destructive` (Podium: `floor` / `queued` /
`destructive`); identity roles map to the agent orb palette (`ORB_PALETTE`, never edited) and, where a
product has them, its art palettes.

## Per product: exceptions kept, violations to fix

### Podium (pilot, applied)
- **Exceptions.** Avatars are circles for everyone (the standard's squircle avatar does not apply).
  Voice glow, goo and wave are guarded effects with fixed places (`effects.guard.test.ts`). Ding is the
  only toast. Shader banners and stickers are allowed on named art surfaces only. Steps (one question per
  screen) already match section 1.
- **Applied in the pilot.** Squircle engine with tier ceilings (8/14/20) mounted at the root; the
  consistency guard now also requires the engine (podium `be7ca39`). Declutter on the shell, Home, a
  channel and People (podium `5751835`): Home's Get started card and empty-group explainers, the
  sidebar People count, the agent platform byline and the People intro sentence are gone.
- **Remaining.** `faint` (about 2.4:1) must stay decoration-only.
  Hit targets are 32px on desktop: coarse-pointer overhang to 44 is not done everywhere. Shell icon
  buttons carry both `rounded-full` and `rounded-lg`, so the engine skips them; pick one. Home for a new
  workspace is now just the greeting: watch it with real first-run users.

### Pipes
- **Exceptions.** Inherits Podium's. Its own: the "shift" dither shader on art surfaces, the phone
  navigation drawer (anti-slop rule 21 exception).
- **Violations.** lucide still imported in `components/ui/icon.tsx` and `micro/hold-confirm.tsx` (icons.md
  says Jiggicons; anti-slop's lucide exception is now stale). 12 em dashes in copy. Port the Podium
  squircle engine and declutter changes once the pilot is accepted.

### Operate
- **Exceptions.** The dashboard is a canvas (layout is data; no fixed arrangement), so section 1's "one
  primary action" applies per panel and per page header, not to the canvas. Signal colours (yellow, teal,
  pink, lime) are identity spent together in one bento, never state. Dark is the default theme. Interactive
  elements are fully round (pills); fields take the control tier. Motion uses one easing and one spring
  (`motion.tsx`), with GSAP on marketing and anime.js for token morphs and FLIP.
- **Violations.** Tier ceilings exceed the standard (cards 20px, app slab 28px): set the ceilings to
  14/20 or record the larger card as an exception with the canvas reasoning. 140 files still import
  lucide. 380 em dashes in `.tsx` strings. 23 `backdrop-blur` uses to triage against section 7.

### Scalar
- **Exceptions.** Twenty's dense structure: 13px body, 4px controls, 8px panels (smaller ceilings are
  allowed). Baby blue is a fill only; words use `--primary-ink`. The ASCII signature and the four motion
  surfaces in DESIGN.md section 6b.
- **Violations.** 353 arbitrary `rounded-[..]` classes: move to tier classes so the engine can read them.
  183 hex colours in `.tsx`. 15 `backdrop-blur` uses outside floating chrome to triage.

### Cadre
- **Exceptions.** Monochrome: primary is ink, bots carry the only identity colour. Mobile is native-first
  (Expo UI, native sheets and menus): squircles there are `borderCurve: 'continuous'`, not the web engine.
  shadcn on Base UI vendored from the official registry only.
- **Violations.** 27 files import lucide. One `--radius` (12px) drives every tier: split into the three
  ceilings. Toast, avatar hover and error shake were skipped in the motion rollout on purpose (minimal).

### Symbolic
- **Exceptions.** No status dots or pills (`no-decoration.test.ts`): state is a word, so the standard's
  dots are replaced by `StatusText`. Success is said in place (`ActionButton`), no toasts. The Wireframe
  marketing template keeps its ruled frame.
- **Violations.** 92 files import lucide. Ceilings 10/12/16 sit between tiers: map to 8/14/20 or record.
  340 hex colours in `.tsx` (many in diagrams; triage). Already closest to section 1 and 2 in spirit.

### stored
- **Exceptions.** Every logged-out page is the purchased Cloudlight template, untouched. Forge UI
  illustrations live in marketing sections only.
- **Violations.** 159 em dashes in `.tsx` strings. 39 `backdrop-blur` uses. Chart series include violet
  next to blue (`--chart-4` beside `--chart-1`): keep it out of any gradient. One `--radius` (8px) for
  every tier.

### Marketer
- **Exceptions.** OriginKit section themes on marketing pages.
- **Violations.** One `--radius` (12px) plus a raw `0.375rem`; 18 em dashes; 11 `backdrop-blur` uses. No
  written app design system yet: this standard is its first; record its palette in this row as it lands.

### Everest
- **Exceptions.** Hairlines, not shadows. Agent presence (status line, step timeline, completion card) is
  the product's signature and stays. Painted textures on intro pop-ups and setup only.
- **Violations (worst in the set).** The agent status line uses a "spark" glyph and `components/app/icons.tsx`
  still wraps lucide `Sparkles`, `Wand` and `Bolt`, used across mail, customers, calls, onboarding and
  auth: banned by icons.md. 43 component files import lucide. 502 arbitrary radius classes across apps.

### company-os
- **Exceptions.** Shopify-admin reference; the founder-approved ASCII ripple hero and post-login welcome
  (DESIGN.md section 10).
- **Violations.** Inputs at 10px and cards at 12px sit between tiers. 152 em dashes in `app/` strings
  (much of it marketing; triage). Otherwise the strictest product in the set: anti-slop plus axe at zero.

### Accounts (Admetos)
- **Exceptions.** Server-rendered HTML with one generated stylesheet; no React, so squircles are the
  native `corner-shape: squircle` CSS only (no engine).
- **Violations.** Dark only: no light theme and no `prefers-color-scheme` in the skin. One
  reduced-motion rule. No 44px touch-target rule. Violet accent on a near-black canvas: check `ink-2`
  contrast on the dark render.

## No dots

Every product obeys the no-dot rule in STANDARD.md section 2. Human presence is the only allowed dot, and each product's guard (`no-dots` in `lint:arch` or its design guard test) names that one primitive in its allow-list. Symbolic's `no-decoration.test.ts` was the first; the rest now match it.
