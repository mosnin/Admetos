# Navigating Files

`pnpm --filter @admetos/e2e files` builds the shell and runs the Files
service with loopback R2 and D1. The navigation and accessibility checks
create private fixture folders there. They should never use a real account.

## Automated checks

The [panel profile](files.md#panel-changes) runs the same scenarios on
Chromium, Firefox or WebKit. Select one engine per run with `FILES_ENGINE`.
The full suite also exercises Chromium-only capabilities. Set
`FILES_CAPTURE_DIR` to an existing temporary directory to collect
screenshots. These can contain fixture names.

- `panel-loading.mjs` interrupts the actual preview module. Check that a
  failed retry leaves the directory available, then reconnect and open
  the file without a page reload. Dismissal must return focus to the row.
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
- In the full suite, `side-reader.mjs` opens a preview from Alt+P, the row menu and the
  inspector. It checks list position, keyboard navigation, PDF and sheet
  controls, a pinned account link, a narrow screen and unchanged Recent
  results. An independent viewer tests a change from copy restrictions
  to download restrictions, then the withdrawal of the grant.
- `accessibility.mjs` runs axe-core in Chromium with WCAG A and AA rules
  through 2.2. Each of the four settings covers 18 Files surfaces. These
  include the folder, three menus, inspector, side preview, selection, grid, full preview,
  find in file, source comparison, the save picker, file chooser,
  device upload, offline review, sharing, suggestions and storage. The settings include light, dark,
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

## Screen reader check

Use an isolated Linux test desktop with a fresh English Orca profile,
a session bus, AT-SPI and a private Chromium profile. Orca debug logs can
include window titles, URLs, content and accessibility events from the
whole desktop. Keep the log in a private temporary directory. Never
record a signed-in production desktop.

1. Start the screen reader with `orca -e speech -d braille --debug-file "$private/orca.log"`. Use a working Speech Dispatcher output module.
2. In that same graphical session run
   `FILES_TEST_SCREEN_READER=1 pnpm --filter @admetos/e2e files`.
   The final keyboard test launches headed Chromium with the accessible
   tree enabled, sets the list view and drives the keyboard on three
   synthetic files. Leave the test browser in front.
3. Run `node e2e/files/check-reader.mjs "$private/orca.log"` from
   `platform`. This checks 17 utterances in sequence, including the
   selection count, the action menu, the details panel, preview name
   and position, focus return and the search field. The check prints
   no captured content. Remove the private log after testing.

This checks the words sent to speech output. It does not measure
pronunciation, interruption, braille output or usability with a physical
keyboard and touch screen. Orca wording may vary by version and locale.
