# Navigating Files

`pnpm --filter @admetos/e2e files` builds the shell and runs the Files
service with loopback R2 and D1. The navigation and accessibility checks
create private fixture folders there. They should never use a real account.

## Automated checks

The integrated run uses local Chromium. To test other browser engines with
the same fixture, install the matching Playwright engines and system
dependencies on a test machine. Run the same suite with
`FILES_ENGINE=firefox` or `FILES_ENGINE=webkit`. That flag switches
`navigation.mjs` only. Set `FILES_CAPTURE_DIR` to an existing temporary
directory to collect screenshots. These can contain fixture names.

- `navigation.mjs` checks one tab stop in each layout, arrow navigation,
  name search, extending and reducing a selection, action and context
  menus, a nested destination, shortcuts, preview close and browser Back.
  It checks focus after trash, Home suggestions and folder inspection.
  Opening a revision in a new tab must retain the workspace and revision
  while leaving the opener inaccessible.
- Its phone scenario checks a long press, cancellation on motion, a second
  touch, a bottom action sheet, focus and Back. It runs with touch events
  in narrow browser views. Device gestures, physical keyboards and screen
  reader touch exploration need separate checks.
- `accessibility.mjs` runs axe-core in Chromium with WCAG A and AA rules
  through 2.2. Each of the four settings covers 11 Files surfaces. These
  include the folder, three menus, inspector, selection, grid, preview,
  sharing, suggestions and storage. The settings include light, dark,
  a 320-pixel viewport, forced colors and reduced motion. A clean scan
  cannot establish WCAG conformance. The rest of the shell, third-party
  renderers and user content have independent accessibility requirements.

## Manual verification before release

1. With a physical keyboard use Tab, Alt+J, Home, End and arrows in a
   list of at least 20 items. Tab should cross the list in one step.
   Space selects, Enter opens, and Shift+F10 exposes all available
   actions. Check that text fields retain native editing commands.
2. With a screen reader verify the file name, type, updated time, selection
   and restrictions. Inspect a file using Alt+Enter. It must stay out of
   Recent. Leave the inspector and preview by Escape. The invoking row
   should regain focus. Delete a row and check the following row, then the
   preceding row when the last one is removed.
3. On iOS with VoiceOver and Android with TalkBack, repeat opening,
   multi-selecting and sharing. Test a long press during a scroll and
   verify the selected count stays fixed. Use the visible row actions as
   an alternative. Check focus with the software keyboard open, in
   landscape, at large text sizes and after browser Back.
4. Repeat with a private folder, a shared folder and a team library.
   Check that inaccessible parents remain hidden, and that a contributor
   who can add a file cannot grant folder access. Verify the same denial
   after a role change from another session.
