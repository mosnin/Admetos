# Files in Admetos

[Files](https://app.admetos.org/files) is a panel in the signed-in Admetos shell. The account switcher determines the active workspace. The backend service keeps its existing `drive` identifier, API, scopes, event names and URNs so earlier links and product installations continue to work. The old `/drive` page forwards to `/files` with the same search parameters.

See also the [service contract](drive.md), [design decisions](../adr/0053-admetos-drive.md), [Cloudflare setup](../runbooks/files.md) and [acceptance tests](../testing/files.md).

## Using Files

To start from an existing export, see [Bringing an export into Files](files-import.md). For measured performance and storage limits, see [Planning a Files library](../testing/files-scale.md).

- Use **New** for a folder, Markdown document, spreadsheet, code snippet or text file. **Upload** accepts multiple files. Upload a folder from **New** or drop its contents onto a writable folder. Directory uploads preserve relative paths. Dropping a folder also preserves its empty subfolders where the browser exposes directory entries. The file chooser can only return folders with files.
- Use **My files** to browse folders. In a team workspace, **Workspace** is shared with members, **Only me** is personal to the signed-in member unless shared, and team spaces have their own membership. In a personal account, My files is the personal root.
- Files remembers your layout, preferred folder sorting and folder colors separately in each workspace. Use **Folder color** from a folder’s actions menu. Other members keep their own choices.
- **Recent** records deliberate opens by this person. Thumbnail loads and connected services reading bytes do not change it. **Starred** is also personal. **Shared with me** shows direct grants. **Apps** lists accessible installed-product attachments. The server rechecks access even when a preference or search index still refers to an item.
- Press `/` to search visible names and indexed content. Open **Filters** in the search bar for advanced search by type, file extension, location, creator, modified dates, minimum size and starred status. Search filters apply across the workspace before paging. A search like `forecast type:sheet by:me after:2026-01-01 is:starred` combines criteria. For a literal operator such as `type:pdf`, put the phrase in double quotes. Date limits are inclusive UTC days.
- The compact controls below the heading narrow the current list by type, creator, date or product, and sort loaded items by name, type, date or size. Load more to include additional items in those controls. Use List or Grid, click an item to open it, or select via checkboxes, Shift ranges or Command/Ctrl+A. F2 renames a focused item and Delete moves selected writable items to trash.
- Use the actions menu for sharing, timed links, upload requests, copying a link, details, versions, location, moving and copying. **Copy link** preserves current access. A new share is an explicit permission change. A copy is independent and inherits access at its destination. Moves stay in the same space. Copies of app attachments and read-only items default to personal storage.
- A selected file downloads its original bytes. A selected folder downloads as a ZIP. Mixed selections use a signed-in stream with up to 100 items including nested contents, and up to 2 GiB. A single folder ZIP allows up to 1,000 files and 2 GiB. Skipped items appear in `Left out.txt`.
- Use the arrows in a preview to step through files. **Details** includes prior versions. Download one revision explicitly, restore it as a new revision, or upload a replacement. An editor saving against a changed base can save its work as a personal copy. The original stays intact.
- Under **Storage**, see actual and reserved bytes and the largest accessible files. Owners and admins can see aggregate usage for live files, older versions and trash and adjust the limit. The quota is for the whole workspace. Private file names are never exposed through these totals.
- **Trash** is scoped to the chosen space. Managers can choose **App files** here. Restore an item or confirm permanent deletion. A folder deletion includes only descendants trashed with that folder. Independently trashed entries retain their own recovery period. A large confirmed deletion disappears immediately and finishes reclaiming storage in the scheduled worker.

### Questions about an image or video

If a private recognition service is enabled, select **Ask about this file**. Choose **Read visible text** for a receipt or title card, or **Find objects** for a common item such as a bicycle. Review the item and check its box. One request processes one version with your permission. Each new check requires a new selection. The panel shows how many of the 12 hourly checks you have left and when they reset. You can ask about existing text or captions without using one.

Open a citation to see the selected version and highlighted area. A video opens at the sample time. Detection can miss items between frames or put a box in the wrong place. Counts apply to matching regions in each sampled frame. A reported color describes pixels around the center of the box. The object detector discards the person category. [Processing details and limits](../../apps/drive/vision/README.md)

## Sharing safely

**Copy link** gives someone a way back to an item they can already access. Use **Share** to grant new access. People, agents and the current workspace can receive targeted permissions.

For a folder, choose **Share → Link** and then choose the intended audience.

- **View link** lets anyone holding it read the folder and its subfolders, including new content. Visitors can navigate, preview or download the current clean revision. The public page omits names of contributors, access grants, older versions, private paths above the folder and account information. A link can last up to 90 days.
- **Upload link** accepts contributions for up to 30 days. Visitors see only the destination name, optional note and their own receipts. They cannot browse the folder with this link. Use a separate destination if the same folder also has readers.
- A file can have a **view link**. Owners can enable file **edit links** for up to seven days. A folder never has a public edit link.

Copy a newly issued URL before closing the dialog. The database keeps its digest. Use **Remove** in the sharing dialog to end a grant. Moving a file outside a shared folder removes it from that link. Trashing the linked folder ends the view link permanently. Changing a person’s access cannot recall copies they previously downloaded.

## Readers and editors

For client-side encryption, key backup and recovery, see [Private keys in Files](files-encryption.md).

The document toolbar writes Markdown for headings, emphasis, links, inline code, lists, tasks and quotes. Use Ctrl or Command with B, I or K for bold, italic or a link. **Preview** renders the document. Use **Write** to keep editing and Ctrl or Command with S to save.

In a spreadsheet, **Find** or Ctrl/Command+F searches the loaded worksheets, including rows and columns on other pages. Enter an address such as `AA90` to jump to a cell in the current sheet. In a CSV or TSV editor, **Sort rows** uses a column of your choice and can keep the header fixed. Use **Undo sort** before the next edit to revert it. Save to commit changes.

The upload limit and the preview limits are independent. Clean unsupported files stay downloadable. The media player depends on the browser's container and codec support.

| Content | In Files | Reader limit |
| --- | --- | --- |
| Images | Zoom, rotate, previous and next. SVG opens as source. | Browser decoding |
| Video and audio | Playback controls and authenticated byte ranges for seeking | Streaming |
| PDF | Page navigation, zoom and extracted page text with a local PDF.js worker | 48 MiB |
| Source, Markdown and text | Syntax highlighting, safe Markdown, edit and save versions | 4 MiB |
| CSV and TSV | Cell editing, quoted values, paste ranges, row and column controls | 8 MiB, 10,000 rows, 256 columns and 150,000 cells |
| DOCX, PPTX, ODT, ODP and related formats | Read text and tables, make a plain-text copy | 24 MiB input, 24 MiB decoded XML |
| XLSX and ODS | Choose a worksheet, read values and make a CSV copy | Same document and worksheet limits |
| ZIP | Browse names, download one member, save a personal copy or extract the whole archive to a new private folder | 64 MiB ZIP, 10,000 members, 24 MiB per extracted member. Extract all allows 100 files, 200 folders and 64 MiB of decoded data. |

Office previews prioritize readable content. They do not run macros, evaluate formulas, follow external document relationships or reproduce full Office layout. A CSV copy uses the selected worksheet's values, including cached formula values when available. It guards against spreadsheet formulas in imported text. Editing an original CSV preserves its existing text. A malformed or clipped sheet cannot overwrite its source. The built-in scanner is a small signature check. A production malware scanning service requires separate infrastructure.

## Transfer and storage policy

The existing service defaults apply. They are defined in `packages/contracts/src/drive.ts`.

| Setting | Value |
| --- | --- |
| Personal / team quota ceiling | 10 GiB / 100 GiB |
| Included storage | 1 GiB per workspace |
| Existing price above the included amount | USD 0.02 per GiB-month, based on daily peak usage |
| File / part size | 5 GiB / 8 MiB |
| Folder upload batch | 2,000 files at once, nested within the service's depth of 32 including the root |
| Browser concurrency | Two files, up to three parts per file |
| Open transfer | 24 hours from initiation |
| Trash retention | 30 days |
| Ordinary version history | 50 recent versions per file. Edit-link revisions are pruned separately. |

An open transfer reserves its entire size. The queue lives in the shell and can keep sending after navigating to another Admetos panel. Pause waits for in-flight parts before resuming. To recover a queued upload after losing the tab, use **Storage → Unfinished uploads → Choose original**. The picker rechecks previously received parts in order, one part in memory at a time. The server requires the original uploader, workspace, still-writable destination and unchanged part revision. A fresh handle invalidates old ones. Discarding a transfer releases its reservation. Personal recovery excludes programmatic uploads, links, requests and in-place version edits.

The in-app player and public folder viewer start large audio and video responses with a 2 MiB R2 read. Further reads grow to 8 MiB, 32 MiB and then at most 128 MiB. The player receives one continuous response for exactly the requested range. A seek can cancel the active read. The service checks the R2 version between reads. A complete 5 GiB playback without seeks uses at most 43 R2 reads. An ordinary single-file download uses one.

Storage accounting follows distinct R2 objects. Identical content may share an object across versions or copies. Removing one reference only releases the bytes when the final reference disappears. Retaining earlier versions or sending items to trash can therefore leave usage unchanged. Interrupted R2 and search cleanup is recorded in D1 for retry.

## Integration for linked products

Use `@admetos/sdk/files` from any registered web product. The picker opens the same Files panel. Call it from a user gesture on a registered HTTPS origin. Pass the app's manifest id and the active Accounts workspace id.

```ts
import { filesUrl, pickFile } from "@admetos/sdk/files";

async function attach(workspace: string) {
  const selection = await pickFile({ app: "notes", workspace, mode: "reference" });
  if (!selection) return;
  return { ...selection, openInAdmetos: filesUrl(selection.urn) };
}
```

| Picker mode | Required setup | Result |
| --- | --- | --- |
| `reference` | Active installation and a registered client declaring `drive:read` or `drive:write` | The selected file and version with existing access rules |
| `copy` | Active installation with `drive:app` declared and granted | A separate attachment in the installed app's space |

Accounts checks the installation, current scopes, exact HTTPS origin and workspace. Files checks again when the person confirms. The opener checks the popup window, origin, one-time request id, app, mode and workspace. The response contains only `id`, `urn`, `versionId`, `name`, `mediaType` and `bytes`. Closing or cancelling returns `null`. The picker never passes a bearer credential or creates a grant in reference mode.

To read bytes, a product uses its authorized token on its server. Request the `urn:admetos:app:drive` audience. Use the person's grant for references or the installation's machine token for its own attachments. Validate the returned id and version on the server before using them.

```ts
import { filesClient, type FileReference } from "@admetos/sdk/files";

async function readSelection(selected: FileReference, accessToken: () => Promise<string>) {
  const files = filesClient({ accessToken });
  const response = await files.read(selected);
  return response.body;
}
```

The client also exposes `list`, `search`, `createFolder`, `metadata`, `usage` and `upload`. For edits pass `replace: { id, versionId }` to `upload`. Handle a 409 by rereading or saving separately. `files.read(id)` follows the current version and `files.read(selection)` pins the selected version. Machine access remains confined to that product's space. Workspace-wide usage is reserved for people. Each external product must adopt the picker or API to display Files in its own interface.
