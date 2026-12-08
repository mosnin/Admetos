# The Admetos product standard

One design for every Admetos product. Each product keeps its identity (palette, typeface, mark, signature
effects) by mapping it onto the roles below; everything else is shared. Rules are written for a coding agent:
apply them, do not re-derive them. Per-product mappings and exceptions: [MAPPING.md](MAPPING.md). Icons:
[icons.md](icons.md). Motion pieces: the Admetos motion kit (`MOTION-POLICY.md`, `transitions/ROLLOUT.md`).

**Precedence.** A product's own written rule wins where it is stricter (Operate's canvas model, Cadre's
monochrome, Podium's guarded effects, the no-dot rule below). Record it in MAPPING.md as an exception. A
looser product rule is a violation, not an exception. Purchased marketing templates (Cloudlight, Alfred,
Wireframe, OriginKit) keep their structure and art: this standard governs app UI only.

## 0. Product before pixels

Pixels come last. Before any screen work:

1. **Name the end user** and the situation they arrive in (what they were doing a second before).
2. **List their jobs**, in their words, ranked by how often they happen. The top job gets the top screen; a
   job nobody has is a feature to cut (`80-20-rule`).
3. **Fix the flow** for the top jobs: the fewest steps, each one a question the person can answer, with the
   system's state visible after every step (Norman's gulfs: can they see what to do, can they tell it
   worked). A broken flow is not fixed by a better screen.
4. **Then the UI**, screen by screen, from section 1 down.

Skills to load, by the question you are asking (installed globally; load before the work, not after):

| Question | Skills |
|---|---|
| Can they tell what to do and whether it worked? | `design-everyday-things`, `affordance`, `feedback-loop`, `mental-model`, `errors`, `constraint`, `forgiveness` |
| Can they see what matters first? | `perception-router`, `hierarchy`, `proximity`, `alignment`, `signal-to-noise-ratio`, `consistency` |
| Is it too much to think about? | `cognition-router`, `hicks-law`, `progressive-disclosure`, `recognition-over-recall`, `80-20-rule` |
| Does it feel right in the hand? | `fitts-law` (targets), `emil-design-eng`, `animate`, `choreograph`, `gestures`, `review-animations`, `apple-design` |
| Does it hold up? | `break-ui` (worst-case data), `fix-layout-shift`, `better-accessibility` |

The routers (`perception-router`, `cognition-router`) pick the narrower principle when you are unsure.

## 1. Start from the person

Before touching a screen, write its card as a comment at the top of the page component:

```
// Screen: <who> asks <one question>. Primary: <one action>. Behind a disclosure: <what waits>.
```

- **One question per screen.** The answer is visible without scrolling at 1440 and at 390. A screen that
  answers two questions is two screens, or one answer and one link.
- **One primary action**, in the primary style, where the eye lands after the answer (top right of the
  page header on wide screens; full width under the content on a phone). Every other action is secondary,
  ghost, or in a menu.
- **Shallow first, deep on request.** Detail sits one level down behind a control that names what is
  inside ("More options", "Show 12 earlier"). Never two levels of disclosure, never a fade that hides
  content to hint at more.
- **Flows that ask for something** ask one question per step, with the step anchored at the top and the
  primary action full width under the field. Editing something that exists stays one surface.
- **Wayfinding.** Every screen says where you are (one title), how to get back, and nothing else about
  navigation. App navigation is instant; it never animates the page.

## 2. Declutter before you add

Run this list on every screen you touch, in order. Each item removes; none restyles.

1. Text that repeats the interface: a sentence under a title that restates it, a label beside an icon
   that says the same word, helper copy on a field whose label is clear. Delete it.
2. A second way to the same place on one screen (a header link and a card link and a sidebar row). Keep
   the one in the place people look.
3. Status chrome nobody acts on: counts that never change a decision, "last updated" stamps, version tags.
4. Boxes around boxes. A list is rows in one surface; a section inside a sheet is a label over rows, not a
   card in a card. One surface, one outline.
5. Decorative icons. An icon stays only if deleting it loses information or an affordance.
6. Dividers where space would do. Add room first; a hairline only where two things would run together.
7. Badges and pills that restate a word already in the row.
8. Duplicate empty-state teaching: one line and one action, or nothing if the surface fills itself.
9. Controls for rare actions sitting at the top level. Move them into the row's menu or a "More" menu.
10. Persistent filters, toggles and view switchers that one default would answer.
11. Explainer cards and onboarding tips the person has already dismissed or completed.
12. Anything you cannot name the job of in five words.

Only then add what the screen's question needs. Removing is reported in the change ("removed X: it
repeated Y"), so the reviewer can check nothing useful went with it.

### No dots (owner rule, every product)

The **only** acceptable dot shows whether a **human** is online, plus when they were last online. Nothing
else is a dot, and nothing pings or pulses:

- Agent and service status, "connected", "live", recording, unread (bells, tabs, sidebar rows), typing
  indicators, notice and banner bullets, list bullets drawn as circles, traffic-light chrome, decorative
  dot fields and carousel pagers all go.
- Replace each with the honest equivalent, or with nothing, and prefer nothing: a word ("Live",
  "Paused"), a count (a NumberFlow count where the product already uses it), or the agent orb for agents.
- A legend swatch is a square, not a dot. A switch thumb, a radio's selected mark and a loading
  skeleton are controls and placeholders, not dots.
- Make it mechanical: each product's guard test or architecture lint carries a `no-dots` check with a
  documented allow-list that names only its human-presence primitive.

## 3. Layout and spacing

- **4pt grid.** Spacing steps: 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 (Tailwind 0.5 to 16). Nothing off
  the scale except a product's documented section steps on marketing pages.
- **Control heights** are metrics, not spacing: 28 (dense row control), 32 (default desktop control), 36
  (prominent), 44 (touch and modal primary).
- **Page body**: one column, max 1024px for overviews and lists, 768px for settings and forms, 40px top
  padding on desktop, 16px gutters on a phone, 24px from 768, 32 to 48px from 1024.
- **Chassis**: navigation panel plus one work surface. Navigation is quiet (neutral, no colour but the
  current-row mark); the person's work is the loudest thing on screen.
- **Responsive** by container, not viewport, inside panels. Below 768px the sidebar is a drawer or a tab
  bar; a record still gets its own page.

## 4. Type

Roles, not sizes. The product maps each role to its face and pixel value; defaults below.

| Role | Default | Rules |
|---|---|---|
| `display` | 28/32, medium (500 to 600), -0.025em | One per page: the page title. `text-wrap: balance`. |
| `title` | 20 to 22/28, medium, -0.02em | Dialog and card titles. |
| `heading` | 15/20, medium, -0.01em | Section headings. Headings are medium, never bold. |
| `body` | 14/20 (13/18 in dense record apps), regular, 0 | `text-wrap: pretty`. |
| `label` | 13/18, regular or medium | Section labels, nav rows. Sentence case. |
| `meta` | 12/16, regular, +0.01em | Timestamps, counts. Never below 12px. |
| `mono` | product mono, tabular | IDs, keys, code, numbers that align. |

- Tracking tightens as size grows and loosens slightly below 13px; never one letter-spacing for all sizes.
- Hierarchy comes from weight, size and ink step together, not size alone. No italics for emphasis.
- Tabular numerals on anything that counts or updates. Spacing in rem so text zoom to 200% holds.

## 5. Colour roles

Names only; each product maps its palette in MAPPING.md. Light and dark are both designed, never inverted.

| Role | Use |
|---|---|
| `canvas` | The floor the panels sit on. |
| `surface` | Cards, panels, the work surface. |
| `surface-inset` | Insets inside a surface (notices, checklists, code). |
| `fill` | Current row, segmented track, chips, quiet buttons. |
| `line`, `line-strong` | Hairlines; hover and dense-boundary hairlines. |
| `ink`, `ink-2`, `ink-3` | Text: primary, secondary, decoration-only meta (`ink-3` never carries meaning). |
| `primary`, `on-primary` | The one primary action fill and its text. |
| `accent` | Focus ring, links, selection, unread. One hue per product. |
| `success`, `warning`, `danger` | State only. Tints at 10 to 12% with full-strength text. |
| `identity-*` | Agent colour fields and orbs, brand art. Never state, never chrome. |

- One accent. Colour shows only where something is alive, new or needs the person.
- State is never colour alone: pair it with a word, a shape or an icon.
- Contrast: body text 4.5:1, large text and UI parts 3:1, in both themes. Measure the dark render.

## 6. Corners: squircles through the engine

Every rounded element has continuous (squircle) corners. The engine, not the author, sets the radius.

- **Engine.** `squircle.css` (knobs, the native corner shape, the paint path), `squircles.ts`
  (measures each rounded element with a ResizeObserver and draws it), `<SquircleRoot />` mounted once in
  the root. Source: overkill-setup `templates/squircle/`. Products vendor it into their lib, unchanged
  except the cap mode, and except that a product may leave a licensed template's own surface out of it
  (stored skips its Cloudlight `.cl` pages). One path generator: `figma-squircle`, corner smoothing 0.6.
- **Every browser draws the squircle, Safari included.** Plain rounded corners are a defect, in any
  browser, and every browser draws the same curve. Chromium draws it natively with
  `corner-shape: superellipse(1.614)` at 1.419 times the radius, fitted to the Figma 0.6 corner within
  half a pixel (its own `squircle` keyword is superellipse(2), visibly squarer). Safari (iOS and macOS) and Firefox take the
  paint path: the engine draws the element's own background, border, box-shadows and focus outline as
  one SVG on the squircle and applies it through `border-image` (outset for the shadow), so the box,
  layout, hit area and text selection do not change, and hover, focus, theme and colour transitions are
  redrawn live. Media (img, video, canvas, iframe) is clipped with `clip-path`. Check the paint path in
  Chromium with `<html data-squircle-force="paint">`.
- **Radius rule.** `radius = min(0.22 x shorter side, tier ceiling, --squircle-max)`. Authors keep writing
  the tier class; the class names the ceiling, the engine computes the corner.
- **Tiers** (ceilings): `radius-control` 8px (rows, small controls, icon tiles, menu items),
  `radius-surface` 14px (cards, panels, inputs, menus, list groups), `radius-sheet` 20px (dialogs,
  popovers, sheets, banners), `radius-pill` full (pills, switches, round avatars). A product may set
  smaller ceilings (Scalar 4/8); it may not add tiers.
- **Circles stay circles**: `rounded-full` or `data-shape="circle"`. **Clip mode** (`data-squircle="clip"`,
  automatic for media) clips to the squircle where `corner-shape` is missing; it cuts outer shadows, so
  elevation goes on a parent and focus rings are inset.
- **Nested corners** come out smaller on their own (the inner element is smaller). Never hand-tune them.
- No raw `border-radius` in CSS or style props outside the engine. Charts, canvas and SVG art are exempt.
- **Native**: SwiftUI `.rect(cornerRadius: r, style: .continuous)`; Expo `borderRadius` with
  `borderCurve: 'continuous'`; `r` from the same rule.

## 7. Elevation and materials

- **Surfaces separate by value step first**, a hairline second, a shadow only for things that float.
- Four shadow roles: `shadow-hairline` (pills, secondary buttons), `shadow-raised` (panels where a value
  step is not enough), `shadow-float` (menus, popovers, toasts, docks), `shadow-modal` (dialogs). In dark
  mode shadows go nearly transparent and the value step does the work.
- **Translucency only on floating chrome over scrolling content** (a top bar, a dock), with a solid
  fallback under `prefers-reduced-transparency` and `prefers-contrast: more`. Never on cards, panels or
  text blocks; never a light translucent layer over another. Products under anti-slop rule 4 stay solid
  and use the motion kit's `progressive-blur` as the scroll-edge effect instead.
- **Modal tasks dim**: a scrim and a 2px backdrop blur behind a dialog. Parallel panels do not dim.

## 8. Motion (Apple physics, mapped to the motion kit)

Motion tells the person what changed, where it came from, or that they were heard. If you cannot say which,
remove it. App navigation never animates.

| Purpose | Value | Kit piece |
|---|---|---|
| Press feedback | on pointer-down, `scale(0.97)`, 100 to 120ms ease-out | `.press` / product press class |
| State change (toggle, tab, check) | 150 to 250ms `--ease-out` | transitions: tabs, success check, icon swap |
| Layer enter (menu, popover, toast) | 200 to 250ms in, 150ms out, from 0.96 scale and the trigger's origin | transitions; product `t-pop` |
| Sheet, drawer, step | spring, damping 1.0, response 0.35 (Motion: `bounce 0, duration 0.35`) | product sheet / Steps |
| Flick, throw, drag release | spring, damping 0.8, response 0.4, release velocity handed in | gestures |
| A number changing in view | roll | `number-flow` (`LiveNumber`) |
| An agent present / working | orb state | `agent-orb` |
| An agent's streaming reply | char wave, plain when done | `reveal-03-stream`; `thinking` before first token |
| Once per sign-in | product mark over "by Admetos" | `preloader` |
| A milestone headline | one sweep | `reveal-06` |

- **Interruptible always.** Never lock input during a transition. Retarget from the current on-screen
  value: CSS transitions (not keyframes) for state, springs for anything a finger or pointer moves.
- **Spatial consistency.** Leave the way you came; anchor popovers to their trigger; Back retraces Forward.
- Never animate from `scale(0)`; start at 0.96 to 0.97. Only `transform`, `opacity`, `filter` animate.
  UI motion under 300ms; explanatory motion up to 500ms; exits faster than entrances.
- **Reduced motion**: springs and slides become a 150 to 200ms crossfade, overshoot is removed, loops
  stop, state still reads. A product setting may reduce motion further, never re-enable it.
- Sound belongs only to the person's own action, on the same frame as its visual. Ambient motion is silent.

## 9. Touch, input and accessibility

- Touch targets 44x44 on coarse pointers; at least 32 on fine pointers, with the hit area overhanging
  the visible control rather than growing the row.
- Every icon-only control has an accessible name. Focus is a visible 2px `accent` ring, never removed, inset on clipped elements.
- Keyboard: menus close on Escape and outside click and return focus; a tab strip is one tab stop.
- Text zoom to 200% does not clip or overlap. Respect `prefers-reduced-motion`,
  `prefers-reduced-transparency`, `prefers-contrast` and the OS colour scheme until the person picks.

## 10. Icons

Jiggicons only, per [icons.md](icons.md): outline by default, solid for the one selected thing, colour is
`currentColor`, 16px in buttons, 17 to 18px in navigation, one icon per row. No sparkle, magic, wand or
lightning icons or emoji, anywhere; agents use `agents` or `bot` or the agent orb. Logos, avatars, charts
and illustrations are not icons.

## 11. Copy

- Sentence case everywhere, including buttons and titles. Plain words; name the thing, then the action.
- No em dashes or en dashes in user-facing text. Commas, colons, full stops.
- No explainer text that repeats the interface; no "Welcome to X" headers on working surfaces.
- Buttons say what happens ("Start call", "Save changes"), never "Submit" or "OK".
- Errors say what happened and what to do next, in one sentence. Success is said in place where possible.
- Every new line of copy in a change is quoted in its description with why it is needed.

## 12. Done means rendered

A surface is done when it has been rendered at 390 and 1440 wide, in light and dark, and looked at; the
repo's design guard, lints, typecheck, tests and one production build pass; and the change reports what it
removed. The step-by-step pass for a repo is `APPLY-BRIEF.md` (kept with the rollout notes).
