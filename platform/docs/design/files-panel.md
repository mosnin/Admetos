# How the Files panel works

Files is a route in Admetos Web. Opening a folder, previewing a video and choosing an attachment in a linked app all use the same workspace and access rules. The shell owns the session. The [Files service](files.md) owns authorization and durable state.

[Try the panel](../testing/files-session.md#try-files-inside-admetos) · [Run focused checks](../testing/files.md#panel-changes) · [Integrate a product](../specs/files-products.md) · [Web gateway](files-gateway.md) · [Follow a save](files-uploads.md)

## Trace a click

```mermaid
flowchart TD
  Shell["Admetos shell"] --> Route["DrivePage · /files"]
  Route --> Scope["ResourceScope · person + workspace"]
  Scope --> Files["Files · route, commands, organizer"]
  Files --> Directory["Directory · location, sort, filters, pages"]
  Directory --> Browser["Browser · list, grid, selection"]
  Browser --> Row["FileEntry / BrowserToolbar"]
  Row -->|Open| Location["Update URL and gallery"]
  Row -->|Action| Command["useCommands"]
  Location --> Preview["Viewer · selected item and revision"]
  Command --> Review["Review dialog when required"]
  Command --> Client["Admetos client"]
  Review --> Client
  Preview --> Client
  Client --> Worker["Web Worker → Files service"]
```

The arrows show events and rendering. For import direction, see the [panel dependency checks](../../apps/web/test/files-architecture.test.ts).

1. [DrivePage](../../apps/web/src/pages/drive.tsx) waits for a verified viewer. [Workspace handling](../../apps/web/src/pages/files/workspaces.tsx) detects a closed session or a link for a different workspace. A person or workspace change creates a fresh resource scope. Do not cache account data in a module variable.
2. [Route parsing](../../apps/web/src/pages/files/browser/route.ts) turns the URL into a location. [Location keys](../../apps/web/src/pages/files/actions/locations.ts) distinguish a folder, search, collection, trash and overview. A location change remounts the directory. Opening an item in that directory preserves the list and its selection.
3. [Directory](../../apps/web/src/pages/files/directory.tsx) combines the location with [browse controls](../../apps/web/src/pages/files/browse.ts) and [paging](../../apps/web/src/pages/files/paging.ts). [useBrowser](../../apps/web/src/pages/files/browser/use-browser.ts) derives one display order, the picker constraints and the available actions for the current render.
4. [Browser](../../apps/web/src/pages/files/browser.tsx) owns the focus region and announcements. The [entry](../../apps/web/src/pages/files/browser/entry.tsx), [menu](../../apps/web/src/pages/files/browser/item-menu.ts) and [toolbar](../../apps/web/src/pages/files/browser/toolbar.tsx) send intents to the route. They share the same selection and capability checks.
5. Opening a file sets `item` and, when applicable, `version`. The [viewer](../../apps/web/src/pages/files/viewer.tsx) reads the selected version. Back returns focus to the original row. The [inspector](../../apps/web/src/pages/files/inspector.tsx) can show details without a full open or a new Recent entry.

## Where state belongs

| Lifetime | Owner | Example |
| --- | --- | --- |
| Signed-in person and workspace | [Resource scope](../../apps/web/src/lib/data.tsx), [organizer](../../apps/web/src/pages/files/organizer.ts) | Library list, permissions, preferences and refresh counter |
| Shell across route changes | [Transfer provider](../../apps/web/src/components/file-transfers.tsx), [offline provider](../../apps/web/src/components/offline-provider.tsx) | Transfer queue and unlocked offline copies |
| Current route | [Commands](../../apps/web/src/pages/files/actions/use-commands.ts), [command dialogs](../../apps/web/src/pages/files/commands.tsx), [organization dialogs](../../apps/web/src/pages/files/organization.tsx) | Pending move, review, undo and settings |
| Current listing | [Selection hook](../../apps/web/src/pages/files/browser/use-selection.ts), [row focus](../../apps/web/src/pages/files/row-controls.ts) | Marked IDs, focused row, range anchor and review |
| One edit or request | [Draft contract](../../apps/web/src/pages/files/draft.ts), [picker](../../apps/web/src/pages/files/picker.tsx) | Base version, active product request and confirmation |

A component imports the module that owns a hook, type or operation. Keep the route and the [legacy action exports](../../apps/web/src/pages/files/actions.tsx) at the outer edge. Use [browser types](../../apps/web/src/pages/files/browser/model.ts) and [command request types](../../apps/web/src/pages/files/actions/requests.ts) without importing a view. The cycle check includes type references, re-exports and literal lazy imports within this panel. It does not analyze the entire Web application.

## Selection across pages

The [membership functions](../../apps/web/src/pages/files/browser/selection.ts) work on stable IDs and displayed order. [Keyboard navigation](../../apps/web/src/pages/files/browser/keyboard.ts), touch, checkboxes and [box selection](../../apps/web/src/pages/files/box-selection.ts) feed the same model.

| Event | Result |
| --- | --- |
| Select A, select C, Shift-select F | A and C remain independent picks. The range adds D, E and F. |
| Shift-select D, then B | The first range shrinks to C–D. Reversing across C gives A, B and C. |
| Sort after picking an item | Membership follows the ID. The next range uses the current display order. |
| Choose all while more pages exist | [Selection review](../../apps/web/src/pages/files/selection-review.tsx) offers the loaded page or a review of the server result. A later arrival is never implicitly selected. |
| Listing refresh increments the revision | Drop a reviewed off-page snapshot before another action can use it. Prefer current row data for visible IDs. |
| Change filter, location or workspace | Start a new selection scope. A draft folder cannot participate in a batch. |

There are three separate responsibilities. Local membership lives in `browser/selection.ts`. [Client operations](../../apps/web/src/pages/files/selection.ts) read a reviewed selection and coordinate long actions. The [service](../../apps/drive/src/selection.ts) owns the scoped selection and rechecks use. Up to 2,000 items can be materialized for ordinary actions. Larger sets use supported batch operations with progress or a narrower selection. Recheck access after review even if the toolbar allowed an operation.

## Add a command

1. Define the intent in [the model](../../apps/web/src/pages/files/browser/model.ts). Put typed dialog inputs beside other requests. Use [team rights](../../apps/web/src/pages/files/team-rights.ts) for presentation and enforce the operation in the [service](files.md#decide-who-can-do-what).
2. Route the intent through [useCommands](../../apps/web/src/pages/files/actions/use-commands.ts). Keep item, menu and bulk triggers consistent. Check read-only and shared items, application delivery restrictions, trash and single-item picker mode.
3. For a confirmation or multi-step action, mount the view from [CommandDialogs](../../apps/web/src/pages/files/commands.tsx). Show the reviewed scope before applying a destructive change. Refresh after a committed result. Offer undo only for confirmed work with an inverse.
4. Exercise keyboard, pointer and phone entry points. Check Escape, returning focus, a changed permission and a failed request. For a product action, verify the installed app, recipient, version and expiry using the [product contract](../specs/files-products.md).

## Keep browsing responsive

Use [deferredView](../../apps/web/src/pages/files/deferred.tsx) for an optional view that needs the network. Call it at module scope and mount the returned component only when requested. Give a modal its close callback. The boundary caches code only, keeps the directory mounted while loading and handles failed imports locally. Errors while rendering a loaded component or fetching its data stay with that component.

Some browsers remember rejected imports for the life of the document. Clearing a React promise alone can leave **Retry** stuck on the same error. The [production build hook](../../apps/web/files-view-imports.ts) handles this for Files imports from modules that directly use `deferredView`.

1. Leave the first literal import in place. Vite knows which code and styles to preload.
2. On rejection, record only an attempt counter keyed by Rollup's relative chunk path. Dismissal, opening another file or retrying does not reload the account shell.
3. The next attempt uses that same build path with a numeric query. No filename, account identifier, error text or server response can supply a module URL. A successful URL remains cached. A permanently missing asset still needs the correct release to be available.

Keep offline dependencies available before disconnecting. The [offline editor](../../apps/web/src/pages/files/offline-edit.tsx) prepares readers and editing modules while a file is being saved for offline use. When adding a format, test the saved item with script requests blocked.

The [build check](../../e2e/files/bundle.ts) walks Vite's static imports, deduplicates files and subtracts JavaScript already required by `index.html`. It sums per-file gzip bytes at level 9. The 180 KiB budget covers the incremental Files route. CSS, images, optional modules, the shell and idle prefetches are outside that number. Check the import chain before increasing the budget. [Run the panel profile](../testing/files.md#panel-changes) to exercise a failed preview import and retry against the built application.
