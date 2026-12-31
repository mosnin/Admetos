# Files in Admetos

[Files](https://app.admetos.org/files) is a panel in the signed-in Admetos shell. The account switcher determines the active workspace. The backend service keeps its existing `drive` identifier, API, scopes, event names and URNs so earlier links and product installations continue to work. The old `/drive` page forwards to `/files` with the same search parameters.

See also the [service contract](drive.md), [design decisions](../adr/0053-admetos-drive.md), [Cloudflare setup](../runbooks/files.md) and [acceptance tests](../testing/files.md).

[Try the sample workspace](../testing/files-session.md#try-files-inside-admetos) with disposable accounts, local D1 and R2 and no cloud credentials.

## Using Files

**Home** shows recent folders, files to continue working on and the current library. Each suggestion explains when you last opened the file or when it changed. Choose the location beneath a file to return to its folder. List and Grid share the same setting as the library. On a phone, swipe the cards sideways to see more. To browse without fetching thumbnails or originals, open **View options** and clear **Show content previews**.

Hide a suggestion until you reopen it or it changes. You can also hide the entire section or change where Files opens in **Files settings**. A direct file link and a linked product’s picker take precedence over the default page.

1. Choose your destination. **My files** is the personal root on a personal account. You and agents with Files access in that account can open these files. In a workspace, the library with the workspace name is shared. **Only me** is private until you share. Team libraries have their own membership. Check the audience before confirming an upload, replacement, copy or move.
2. Choose **Upload**, select **New → Upload folder**, or drag files or folders onto a writable location. Folder uploads keep relative paths. Dragging can preserve empty subfolders if the browser provides the entries. The file chooser only returns folders with files.
3. **New** also creates folders, Word documents, Markdown, Excel workbooks, PowerPoint presentations, CSV sheets, snippets and text files. You can start a scan, receive a copy, use an approved template or choose **Supported formats** to see the capabilities of this installation.
4. Click a file to open it. **View details** shows metadata, the author, current private manager where applicable, access and recent activity. Use **Preview beside list** to move through files while keeping the directory in view. Switch between List and Grid and customize your folder colors.
5. **Recent** follows deliberate opens. **Starred**, preferences and personal collections belong to the current person and workspace. **Shared with me** lists grants. **App files** contains accessible attachments saved by installed products. A shortcut or collection can never grant access by itself.

For an existing library, see [import a Drive export](files-import.md), [copy between accounts](files-transfers.md), [sync a computer folder](files-sync.md) and [plan a large library](../testing/files-scale.md).

### Paste a screenshot or files from your computer

Open a writable folder and press **Ctrl+V** or **⌘+V** outside a text field. Check the preview and file name for a single image or select the files to include in a batch. Confirm the audience before upload. Choose **Only me** in a workspace to save at your private root. The name, duplicate and storage checks follow your choice. Text, rich text and links on your clipboard stay out of the upload. Use **New → Upload folder** for a directory or **Upload** if the browser cannot supply files for paste.

If you copied or cut an item inside Files, the Files clipboard takes priority until you clear it. Press **Escape** outside a field or choose **Clear clipboard** to paste from the device again.

### Copy or move across Files tabs

Use **Open in new tab** on a destination folder or open a second Files tab in the same workspace. Select files or folders in the first tab, then press **Ctrl+C** to copy or **Ctrl+X** to cut (use **⌘** on a Mac). In the other tab, choose **Paste here** or press **Ctrl+V**. Review the destination and any changes to inherited access before confirming. **Paste as shortcut** links to the existing items and preserves their access rules.

Other tabs in the same sign-in can pick up a selection of up to 100 items for ten minutes. They see a count until you paste. Files rechecks every item before showing its name. If a file changed or access was removed, make a new selection. Clearing the clipboard in one tab also clears it in the other connected tabs. A completed move refreshes the original listing.

This uses temporary, sealed references between open Files tabs. The browser does not put file contents or access links on the system clipboard. Larger selections, disconnected tabs and browsers without cross-tab communication retain in-panel paste. To take a file to another account, use **Copy to another account** and review the recipient instead.

### Use a file in another Admetos panel

Open **Choose from Files** in a discussion, document or supported composer. Browse, search, remove a selection or choose **Upload from device**. You can also drop individual files into this picker or paste them outside a text field. Review any pasted names and choose **Continue** to check their availability and the cost. Use the main Files panel for folders.

1. Review the names, destination and storage estimate. A workspace upload goes to **Only me**. On a personal account it goes to **My files**. An existing file with the same name stays unchanged. The proposed name appears in the review.
2. Upload, pause, resume or continue in the background. The transfer tray follows you around the shell. Closing the picker does not delete an upload.
3. Choose the finished uploads and review your selection. A changed, moved or unavailable upload is left out. Select **Attach**, **Use**, **Link** or the appropriate action for the panel. You can cancel the selection and keep your files.
4. Check who can open the files before posting. Uploading and selecting a file does not send it to another person, grant an app access or post a message.

An installed product can use the [Files picker and SDK](files-products.md). Each product decides which file types, actions and size limits it supports.

Check the product name and address above the file list. Select an item to preview it or choose it for review. In a single-file picker, checking another item replaces the previous choice. For several files, choose **Choose more** in the review to keep those choices while browsing other folders. If only part of a selection fits, the toolbar shows the eligible count and bytes. Check the names in the review before approving. For a destination, open the folder and select **Choose this folder**. This also works in an empty folder.

### Find, select and organize

- In a workspace, select the library title to switch locations. List rows use distinct icons for documents, worksheets and presentations. Grid shows page previews when available.
- Press `/` to search names and indexed content. Choose **Search in folder** to include its descendants. Combine filter chips or enter `forecast type:sheet by:me after:2026-01-01 is:starred`. Put a literal operator such as `type:pdf` in double quotes. Search visible discussions, assignments, workspace labels and who shared an item. A hidden parent stays hidden.
- Open **View options** next to **List** and **Grid**. Choose compact, comfortable or spacious spacing. In lists, keep just the name or add up to three columns in any order. Choosing a column already shown swaps the two positions. The leftmost columns have priority as the window narrows. Search results and Trash keep a link to the item's location even with that column hidden.
- Turn off **Show folders first** to sort folders and files together. Search relevance and the default timeline order in Recent still take priority. Turn off **Show content previews** to replace thumbnails and excerpts in the browser with icons. You can still open previews. This preference changes what you see and does not disable indexing. Apply to save for this workspace or cancel to leave your view unchanged.
- Directory filters and sorting apply before paging. Select with checkboxes or Shift ranges, or hold on a touch screen. Where offered, select the full matching set, exclude individual rows and review the count before applying a group action.
- With a mouse or pen, drag from the margin beside a list, a grid gap or the space below the last item. Hold near an edge to scroll through loaded items. Hold Shift to add to your selection, or Ctrl or ⌘ to toggle items. Press Escape before releasing to cancel. Click empty space to clear.
- Drag an item or selection onto a folder, a parent in the path above the list or a library in Locations. Pause on a branch to expand it. The sidebar follows up to 32 folder levels. A solid outline means Move. Hold Ctrl or Option to request Copy, shown with a dashed outline. Going to another library offers a copy and leaves the original in place. Check the destination and audience, exclude any unwanted items and confirm. Use **Undo** to reverse eligible changes.
- Check **Will inherit** and **Will leave** on each move. Each count represents grants. One person can have several. Direct shares travel with the original. A new reader on either path, a different login, an expired review or a changed item can prevent the move or Undo. Check the results, then reopen Move for any skipped items. Copying a folder also checks access as each item lands. Earlier successful items can remain if a later one is skipped.
- F2 renames a focused item. Delete moves eligible items to Trash. Cut, copy, paste and paste as shortcut use the same destination and access checks as the menus. Review any new readers before a move. **Move to team library** is a separate transfer with a review of access, links, versions and storage attribution.
- In a preview, navigate with the arrows. Use **Details** to open an earlier revision, download it, retain it, restore it as a new revision or replace the current file. If the base has changed, preserve your edit as a separate copy.
- A file downloads in its original format. Review a folder or mixed selection before downloading ZIP parts. Each part contains at most 80 entries. A plan covers up to 4,000 items, expires after an hour and offers part sizes from 128 MiB to 2 GiB. Oversized individual files are listed separately. Recheck omissions when you extract the parts together.
- **Storage** shows actual bytes, pending reservations, your largest accessible files and the effects of existing quotas. Members can request more capacity. Managers can review daily peaks, library budgets, approval costs and past charge attempts. Aggregated figures withhold private file names.
- **Trash** is scoped to the chosen space. Managers can choose **App files** here. Restore an item or review what a permanent deletion would remove. A deleted folder includes only descendants trashed with it. Independently deleted entries retain their recovery period. Large purges finish reclaiming storage in the scheduled worker.

### Work with a selection

Use **Ask about this file**, select **Organize** and **Ask about selection** for several files, or review sources above search results. The panel checks up to ten exact saved versions and shows passages and their locations. Partial reads have a coverage notice. Files that changed, lost access or no longer allow copying or downloading are left out.

Ask a question using words from the source. In plain text, the subject can appear in one sentence and the instructions in the next. Files can quote both together when they share a line, contain all the search terms and fit in a 420-character excerpt. Follow the citation to check the original wording and context.

Choose **Highlights** to skim the selection. Your hidden question stays in the current panel and is left out of the request. **Compare sources** lines up passages by file, groups identical excerpts and links dates, currency amounts and percentages to the originals. Figures keep their original spelling and units. Recognition can miss a format, so review the text before making decisions.

Use **Ask a follow-up** to keep a topic in the same passage or clear **Keep previous topic** to search the entire selection. **Ask about this** narrows a comparison to a single file. The panel remembers up to five recent questions in memory. Changing sources or hiding the page clears this history. Switching away also dismisses the answer. Access is checked before each comparison and refreshed while the answer is visible.

**Open in Chat** brings the question and version references into the Files panel in the same Admetos tab. Review and run it there. This panel retrieves matching text and captions. It sends no message to an agent. [Linked-product setup](files-products.md) explains references, copies, explicit actions and responses.

Use **Organize these files** to review suggested destinations and exclusions. Review the audience again before sharing. A reviewer can correct a suggested label. A suggestion alone never publishes a classification or moves a file.

Choose **Save excerpts** to keep an editable Markdown note. It contains quoted text, source names and links to the saved versions. Your questions and the conversation history stay out of the note. One-time media checks are excluded. Review the destination, inherited access and any permissions a replacement keeps. Readers of the note can see the copied words even if their access to the originals changes. Each link still requires access to its own file.

When you cite a transcript, Files records the media revision, time, language and caption edit. An older citation still opens the recording at the saved time and warns when the captions have changed or disappeared. If another editor changes a track, copy your draft before reopening the file.

### Questions about an image or video

If a private recognition service is enabled, select **Ask about this file**. Choose **Read visible text** for a receipt or title card, or **Find objects** for a common item such as a bicycle. Review the item and check its box. One request processes one version with your permission. Each new check requires a new selection. The panel shows how many of the 12 hourly checks you have left and when they reset. You can ask about existing text or captions without using one.

Open a citation to see the selected version and highlighted area. A video opens at the sample time. Detection can miss items between frames or put a box in the wrong place. Counts apply to matching regions in each sampled frame. A reported color describes pixels around the center of the box. The object detector discards the person category. [Processing details and limits](../../apps/drive/vision/README.md)

## Sharing safely

See [the sharing guide](files-sharing.md) for named grants, meetings, guest codes, timing and revocation. [Preservation controls](files-preservation.md) cover holds and authorized exports.

**Copy link** gives someone a way back to an item they can already access. Use **Share** to grant new access. People, agents and the current workspace can receive targeted permissions.

In a preview you can also link to a precise place. Select **Link to this time** while listening or watching, **Link to this page** on a PDF, **Link to this slide** in a deck or **Link to this cell** on a worksheet. The link uses the current workspace, saved version and position. It excludes your search, the contents of the cell, any private sort or filter, and the storage address. A selected cell follows its original row. The recipient needs access to that version, including after a replacement. If your browser blocks copying, select the displayed address and copy it manually. These controls appear on eligible signed-in previews.

For a folder, choose **Share → Link** and then choose the intended audience.

- **View link** lets anyone holding it read the folder and its subfolders, including new content. Visitors can navigate, preview or download the current clean revision. The public page omits names of contributors, access grants, older versions, private paths above the folder and account information. A link can last up to 90 days.
- **Upload link** accepts contributions for up to 30 days. Visitors see only the destination name, optional note and their own receipts. They cannot browse the folder with this link. Use a separate destination if the same folder also has readers.
- A file can have a **view link**. Owners can enable file **edit links** for up to seven days. A folder never has a public edit link.

Copy a newly issued URL before closing the dialog. The database keeps its digest. Use **Remove** in the sharing dialog to end a grant. Moving a file outside a shared folder removes it from that link. Trashing the linked folder ends the view link permanently. Changing a person’s access cannot recall copies they previously downloaded.

## Readers and editors

Open **New → Supported formats** for the capabilities currently available. File storage, preview, full-text search, editing and export have different limits. Any eligible file can be stored. An unsupported preview can still be downloaded if policy permits.

| Content | What opens inside Files | Main reader limit |
| --- | --- | --- |
| Images | Zoom, rotate, browse neighboring files, cite a region or leave an area comment. SVG opens as source with an optional static drawing. | Browser decoding, plus an optional HEIC, AVIF, TIFF and PSD preview up to 24 MiB. |
| Video and audio | Authenticated range playback, seek, speed, captions, transcript search, timed comments and private resume. Optional 480p and 240p playback copies. | Browser codecs. Quality changes require the private renderer and a supported video up to 128 MiB and four minutes. |
| PDF | Pages, outline, thumbnails, find, rotation, supported form fields, ink and highlights. Save a version or a copy when permitted. | Preview up to 256 MiB online with versioned reads. Fill and annotate up to 48 MiB. |
| Text, Markdown, HTML and code | Language highlighting, formatted Markdown, a separate static HTML view, comments at a selection and revision-aware edits. | Editor up to 4 MiB. Larger UTF-8 files open in read-only sections. |
| CSV and TSV | Grid, search, editing, paste, row and column operations, sorting and personal analysis. | 8 MiB, 10,000 rows, 256 columns and 150,000 cells for the grid. Larger text files open in sections. |
| Jupyter notebooks | Browse code and notes, search cells and inspect saved results and errors. The original JSON stays available. | Version 4, up to 4 MiB and 500 cells. No code execution. |
| SVG | Switch between source and drawing, zoom and change the background. | Drawing up to 1,048,576 characters. Some effects, fonts or complex details may be omitted. |
| EPUB | Text view with chapter navigation, Find and private resume. | 24 MiB file, up to 500 sections, 2 MiB per chapter, 12 MiB expanded text and metadata. |
| Pages, Numbers and Keynote | Saved Quick Look PDF or one preview image, when included. | PDF up to 16 MiB or JPEG or PNG up to 8 MiB and 32 megapixels. |
| Saved email | Inspect senders, recipients and the message text. Find a word, browse attachments and save selected copies privately. | EML up to 16 MiB with up to 100 attachments. Text preview up to 1,048,576 characters. |
| Word and related documents | Text and tables, document editor, headings, lists, images, page breaks and DOCX output. | Reader up to 24 MiB. Optional page layout. |
| Excel and related workbooks | Worksheets, cached values, cell search and CSV export. Native workbooks support formulas, charts, validation and summary tables. | Reader up to 24 MiB. Grid limits also apply. |
| PowerPoint and related slides | Slide text, presentation mode, speaker notes, editable shapes, images and PPTX output. | Reader up to 24 MiB. Optional page layout. |
| ZIP | Browse, sort, search, inspect two nested archive levels, download a member or extract selected paths to a new private folder. | 5 GiB with versioned range access, up to 10,000 entries, 8 MiB of directory data and 24 MiB per in-memory preview. Save larger eligible entries individually up to the upload limit. Extract up to 100 files, 200 folders and 64 MiB of expanded content per batch. |
| TAR and gzip | Browse, search and extract regular files and folders. Inspect a ZIP inside a TAR or a TAR inside a ZIP. | TAR up to 64 MiB. TGZ, TAR.GZ or GZ up to 32 MiB compressed and 64 MiB expanded. |
| 7Z, RAR, XZ and bzip2 | Browse, search and extract supported entries. Split volumes and protected archives may require another app. | 24 MiB compressed, 64 MiB expanded, 10,000 entries. |

### Inspect a vector drawing

Open an SVG and choose **Preview SVG**. Select **Fit to window** or zoom from 50% to 400%. A dark or checkerboard background can reveal pale shapes and transparent areas. **Back to source** returns to the exact text, where you can use Find, comment on a selection or edit the file if permitted.

Files builds a static drawing on this device. It supports basic shapes, paths, text, simple styles, gradients and local shape references. It leaves out linked images, animations, scripts, filters, embedded web content and unsupported styling. If the preview differs from the original, open the original in your design software. The original download and stored versions stay intact.

### Read an EPUB

Open the book, then choose a chapter or use **Previous** and **Next**. With focus in the text, the left and right arrows change chapters. Adjust the text size with the zoom controls. **Find** searches all readable chapters locally. Move through matches to see the heading or passage in context.

On your next signed-in visit, **Continue at chapter** returns to the chapter you chose on that exact version. Choosing the first chapter clears the saved position. Search terms and search jumps stay local. Offline copies and books inside ZIP files do not write reading positions.

The reader follows the publication order and shows text. It can omit unsupported or empty sections and imagery. It never loads external styles, fonts, scripts or linked resources. Above six million UTF-16 code units, an excessive number of XML elements or the preview limits in the table, use an e-book reader. Publications that declare rights or encryption require an authorized reader.

### Inspect a Pages, Numbers or Keynote document

Open a single `.pages`, `.numbers` or `.key` package in Files. **Saved PDF preview** supports pages, zoom, text and Find. A presentation can also use **Present**. **Saved image preview** displays one picture with zoom controls. The preview can be incomplete or older than the document. Open the original in its authoring app before relying on it.

This reader looks only for a recognized embedded preview. It cannot edit Apple documents, follow external references or unlock protected packages. Other images and attachments stay inside the package. For a versioned upload above 8 MiB, Files reads the ZIP directory and the preview in parts. Public reads without a version identifier are limited to 64 MiB. The normal offline limits apply.

### Read a saved email

Open an **EML** file to read its text and addresses. **More headers** can show a reply address, copy recipients and the message ID. Files does not verify the sender. It shows plain text or extracts text from HTML on this device. It never loads tracking images, opens links or contacts a mail server. The original message stays intact.

Choose **Browse attachments** to inspect entries. Files assigns distinct names when an attachment has an unsafe, missing or repeated name. Review any unfamiliar files before you open them. **Save to Files** asks before creating a private copy. It checks your access to the exact message version again. A message inside another file lists its attachments. For a second level, save that message separately and open it.

### Write a code snippet

Choose **New → Code snippet**. Name the file and choose a language or type the extension. A name without an extension gets `.js` unless it is Dockerfile, Makefile or Gemfile. To revise an existing snippet, open it and choose **Edit file**. The editor reads source locally. It does not run programs or follow their links.

- Choose two spaces, four spaces or tabs for indentation. Select lines and press Tab or Shift with Tab. The **Indent** and **Outdent** buttons also work on a phone. Press Escape then Tab to leave the editor by keyboard.
- Choose **Wrap** for long lines. **Go to line** or Ctrl or Command with G takes you to a line by number.
- **Find** or Ctrl or Command with F searches for literal text in a line. Enter moves forward and Shift with Enter goes back. Use **Aa** to match case. **Replace all** is a single undo step. Narrow the query if it matches more than 10,000 times.
- Ctrl or Command with S saves your changes. To put them aside, choose **Cancel → Keep draft**. A saved edit retains the original UTF-8 byte-order mark and line ending convention. For mixed line endings the editor shows which convention will apply.

The editor offers 30 syntax modes. It turns off highlighting above 262,144 UTF-16 units or 4,000 units per line. Editing stays available up to 4 MiB of UTF-8. Larger files open as read-only sections.

### Read a notebook

Open an `.ipynb` file to see its saved record. **Filter cells** looks for text in code, notes, saved text results, errors and plot descriptions. Choose **With errors** to inspect saved exceptions and standard error output. The run number reflects the last saved execution, which may predate a change to the code. You can collapse individual results, copy a code cell when allowed, or use **View JSON source** to inspect the original. Editing changes the JSON. Files never starts a kernel.

The reader shows 15 cells per page. Each cell source and saved text output supports up to 262,144 UTF-16 code units. A code cell may have 100 outputs and the notebook may have 1,000. Up to eight saved PNG or JPEG plots appear, each with a maximum of four megapixels and 2 MiB of encoded data. Where possible, the reader uses a supplied plain text alternative. Widgets, scripts and remote media stay disabled. If the notebook format or size is unsupported, switch to the source.

### Read a large PDF

Above 48 MiB, Files requests parts of the current or selected version as needed. Use **Pages**, **Bookmarks**, **Find**, **Text**, the page number or Page Up and Page Down. Find may load more of the file while it looks through the pages. Changing pages and returning to the tab check access even if you opened that page earlier.

The online reader reserves space for the document and limits a single group of requested data to 16 MiB. A page with an unusually large image or complex structure may require downloading the PDF. A read error offers a retry. Files keeps form filling and markup within the smaller size limit.

### Open a large ZIP

Files loads archives above 8 MiB in parts. It requests the directory first and reads individual entries as you open or extract them. Each request uses your current access to the same version. If your connection drops, open the entry again. If access has changed, reopen the ZIP. A folder view link can read entries while the link is valid.

**Extract selected** preserves folders, including empty ones. The review shows the expanded size and destination before any upload. **Stop extraction** cancels preparation and keeps your selection. Once uploads have started, use the transfer controls. ZIPs inside the archive stay compressed when extracted.

**Save to Files** can copy one large ZIP entry without downloading the full archive. Open the ZIP in the signed-in panel, find a file larger than 24 MiB and review the proposed name, destination, available space and cost. In a team workspace the destination is **Only me**. In a personal account it is **My files**. Choose a different name if one is already taken. Keep the preview open until the copy is ready, then choose **Open file** or **Back to ZIP**.

The browser reads the selected entry in parts. Files checks the expanded length, checksum and your current permission to copy before sending the last part, then rechecks access before completing the upload. The copy goes through the normal inspection process. **Stop saving** cancels a transfer before finalization. A new attempt starts from the beginning. A failed cancellation can leave a reservation until cleanup.

This option covers single regular stored or deflated entries in the original ZIP, including files inside its folders. The expanded size may be at most 256 times the compressed size and must fit the current upload limit, up to 5 GiB. It requires a signed-in viewer who may download and copy. A public link, offline preview or archive nested inside another archive does not offer a large copy.

Very long directories, unsupported compression, encrypted entries, unsafe names, duplicate paths and oversized members may require the original ZIP. Ordinary in-memory previews and batch extractions limit compressed data to 32 MiB per member and 80 MiB per extraction, in addition to the expanded limits above.

### Open TAR and gzip files

Open a TAR, TGZ, TAR.GZ or GZ file. A gzip file with a single member takes its name from the file in Files. For example, opening `Roads.csv.gz` shows `Roads.csv`. For a compressed TAR use `.tar.gz` or `.tgz`.

The browser reads the archive on your device. The same selection and private extraction controls apply as for ZIP. Each member can be up to 24 MiB. The browser allows up to 10,000 entries, two nested levels and 96 MiB of retained archive data. It checks TAR headers, paths, gzip checksums and expanded sizes. TAR headers do not include checksums of individual file contents.

Select a smaller group if the archive contains links or special files. Files will not create links, devices or special files when extracting. For sparse files, non-UTF-8 names, multi-part gzip, unsupported metadata or an archive above the limits, use a compatible local application.

### Inspect 7Z, RAR, XZ and bzip2

Open the archive, browse folders or search within the file. Select regular entries and choose **Extract selected** to review a private copy. Files checks the source revision and your access again before preparing the copy. The upload tray shows progress after confirmation.

Single-stream `.xz` and `.bz2` files use the outer name without the compression suffix. Use `.tar.xz`, `.txz`, `.tar.bz2`, `.tbz` or `.tbz2` for a compressed TAR. Archive search and private storage work for these formats even when previewing the contents is unavailable.

Files reads these formats in a dedicated browser worker. The preview supports up to 24 MiB compressed and 64 MiB expanded with up to 10,000 entries. The 96 MiB limit across nested previews and 24 MiB limit for an individual extracted file still apply. Large dictionaries, unsupported compression, split volumes and password protection can require a compatible desktop app. Download the original if allowed.

### Play photos

If this browser can’t decode a HEIC, AVIF or TIFF image, a configured renderer can prepare a converted preview in the signed-in viewer, side panel and slideshow. It shows only the first image or TIFF page and may have less detail or different colors. The preview is limited to 4,096 pixels per side. Some HEIF layouts are unsupported. Download the original for all pages and full quality.

For a Photoshop file, the signed-in viewer can show the RGB image saved with the layers. This needs the private renderer and an 8-bit or 16-bit PSD up to 24 MiB and 32 megapixels. The preview ignores extra channels and color profiles. It may look different from the layered design. For layers, transparency, color matching or an unsupported document, download and open the original in a design app.

Open a photo and choose **Slideshow** to play the photos in the current view, starting with this one. The show skips documents and uses just the photos already loaded. Open a photo by its link or by itself and choose **Expand** for the same zoom and rotation tools. The original stays unchanged.

- Change the time per photo from two to fifteen seconds. The timer starts once the picture is visible. Choose **Loop slideshow** to repeat, or **Photo strip** to jump to a nearby photo.
- Swipe or press Left or Right to move. Pinch, double-click or use + and − to zoom. Drag or use arrow keys to pan. When zoomed, Shift with Left or Right changes photos. Use 0 to fit and R to rotate. Manual navigation pauses playback.
- **Open file** goes to the current photo’s preview. Escape returns to the original preview after leaving full screen.
- Files checks access as it opens each photo and when you return to the tab. A changed version pauses the show for confirmation. If you lose access, skip the photo or return to preview.

### Editing and collaboration

Documents, workbooks and presentations created in Files keep their editable source. An imported Office package may support a focused edit, a separate editable copy or preview only. External references and macros do not run. Check the proposed output before replacing a file with unfamiliar layout, formulas, protections or embedded features. Keep the original to preserve anything a different application needs. [Editing together](files-editors.md) covers joining a session, live cursors, conflicts and explicit publication.

In Markdown use Ctrl or Command with B, I or K for bold, italics or a link. Switch between **Write** and **Preview**. Ctrl or Command with S saves a revision. In a spreadsheet, **Find** or Ctrl or Command with F searches the loaded worksheets. Enter an address such as `AA90` to jump within a sheet.

**Details** shows search coverage. Eligible text is indexed in stages up to 8 MiB. Eligible Office and PDF sources up to 20 MiB have bounded text extraction. With the optional processor, **Recognize text** can read scans and the first eight pages of a PDF. A search hit can open the matching paragraph, sheet, slide, page, line or caption. Read the coverage notice before concluding that something is absent.

Search results for supported Office files can show the worksheet and address, document paragraph or slide. Click the result to open that location in the version that matched. For a repeated range in an OpenDocument spreadsheet, the link opens the first matching cell. A result outside the grid’s row or column limits can still be read in the original.

### Check a spreadsheet before editing

In a CSV, TSV or workbook grid, open **Filter and sort**. Choose whether the first row is a header, choose a sort direction and combine up to five conditions. All active conditions must match. Row numbers stay tied to the original sheet so you can leave a comment on the right cell. **Clear view**, changing worksheets or following a match returns to the full grid. The original, downloads, exports and editable copies keep the complete data.

Choose **Select cells** and enter an address or a range such as `B2:D14`. You can also drag across cells, Shift-click the opposite corner, or hold Shift and use the arrow keys across pages. A selection follows the visible order between the two original addresses. Ctrl or Command with A selects the visible sheet. Escape clears the selection.

The summary counts filled cells and shows the sum, average and extremes of plain decimal numbers. It skips formatted currencies, percentages and formulas displayed as text. **Copy values** copies a tab-separated rectangle when allowed. The clipboard limit is 150,000 cells and 4 MiB. Formula-like text is prefixed with an apostrophe to protect the receiving sheet.

### Edit a CSV or TSV

Use **Edit sheet** to change values in the original order. Paste a tab-separated block starting at a cell. **Edit range** accepts an address like `C2:C40` and shows how many cells would change. Fill down from the first row, fill right from the first column, set or clear several values, or replace exact text. Select **Match entire cell** to avoid changing partial matches. Inserting or deleting rows or columns affects the full width or height, even outside the range.

Use **Undo** or Ctrl or Command with Z in the grid. Add Shift to redo. Files groups continuous typing within a cell and keeps up to 30 recent changes while the editor is open. Large changes shorten this history. A new edit clears redo. On a phone **Rows & columns** contains the commands to add or remove a single row or column.

Changes become a saved version when you choose **Save version**. Use **Versions** to return to a previous publication. For calculations and charts, start from **Analyze a copy** in the preview.

### Find inside a file

In a text or code preview, choose **Find** or press Ctrl or Command with F. Enter a phrase from one line and press Enter. Files searches the UTF-8 source, including punctuation. **Aa** matches case. Enter moves forward, Shift with Enter moves back and Escape closes Find. In signed-in previews that permit copying, **Copy link** points to the exact match in that version. A link does not grant access.

Find can reach text beyond the workspace index. Large text files and delimited text above the grid limit open in sections. Find reads at most 32 MiB in a pass and pauses after 100 new matches. Choose **Continue** to go further. For a larger file, **Read through end** removes the per-pass byte limit, so a search may transfer the entire file. Pause at any time. Refine the phrase if you reach 5,000 matches. A progress percentage means part of the file remains unchecked. The query stays in this tab. Closing Find or switching away clears it.

To take a folder or a selection offline, choose **Make available offline** from its menu or **Organize**. Review the individual files and storage estimate before saving. Check which versions are ready in **Offline**. Copies and queued edits expire within eight hours and require this tab to stay open.

See [confidential files and recovery keys](files-encryption.md), [working without a connection](files-offline.md), [computer access and local Office checkout](files-sync.md) and [managed scanning](../runbooks/files-processors.md).

### Restore several files to an earlier time

Select files and choose **Organize → Restore by time**. To check an entire space, use **Files settings → File recovery**. Choose an earlier time in the device’s displayed time zone. Files rejects a skipped hour and asks which UTC offset you mean when a clock change repeats a time. The shortcuts use elapsed hours. The preview shows the chosen instant and the saved version times, including milliseconds.

Review each proposed version and any skipped files, then select which ones to restore. Each restore saves a new version. Names, locations, permissions and locked files stay as they are. **Recent operations** shows progress and offers undo while eligible. If someone changes a restored file again, undo skips it. Use **Trash** for deleted files.

### Check remaining storage

Open **Storage** to see how much the workspace can still accept. Solid sections show saved bytes. Stripes show the space set aside for unfinished uploads and drafts. Both use the same storage limit. Files warns you at 90% of that limit. Billing holds can further reduce how much you can upload.

**Exact storage usage** shows byte counts. Managers can see how much is in current files, older versions and Trash. Those totals include private files. You can only see names you have permission to open. **Refresh breakdown** gets fresh totals when the amounts changed during loading.

Save another version only if you need it. Moving a file to Trash keeps its storage until permanent deletion. A copy can share the original’s bytes until one changes, so deleting either copy alone might free no space.

### Check what older versions use

Go to **Storage → Review older versions**. Use a filename or part of one, filter by retention and browse 40 versions at a time. The largest revisions come first. The totals cover the workspace. The review lists only versions you can open outside Trash. Managers see the same access checks as everyone else.

**File size** measures the selected version. **Unique storage** counts the bytes that no other version uses. For example, copying a file and then replacing its original can leave both the copy and the first revision pointing to the same bytes. Deleting that revision alone would free nothing. A dash means the estimate is unavailable.

Select a row to open the exact revision. In **Details**, open **Actions for version** next to the highlighted number. With edit access, **Storage and retention** shows known references and whether you can keep the version. Review the estimate again before you confirm **Delete version**. Removing a version is permanent and can break links. The current version and other copies stay intact.

### Compare a local copy with a saved version

Open **Details → Verify file** from the list or preview. For an earlier version, open that version first. Check the number before you start.

- **Download and verify** saves a new copy where a secure browser provides a local save picker and Files supports the extension. Choose an unused name with the same extension. Files refuses a nonempty destination. Keep the dialog open. **Pause download** pauses this transfer until you resume. If you lose your connection, reconnect and resume in the same tab. Files checks access again and requests only the unfinished ranges.
- **Choose local copy** reads a file on this device. Files checks the size and contents against the selected revision. The local name, contents and checksum stay on your device.
- **Verify stored bytes** reads the complete saved version over your connection and compares the result with its upload record. You can cancel the read. If a comparison fails, keep the original until you’ve checked which file and version you used.

A verified download stages each 8 MiB part. Switching tabs pauses the network transfer. If access changes, a range fails validation or the checksums differ, Files discards the staged final copy. The browser may leave an empty file. After saving, Files checks the bytes on disk. Stopping that final check leaves your saved copy in place. By default all progress and device handles stay in this dialog. For other browsers and file types, use **Download**, then **Choose local copy**.

**Copy SHA-256** copies the standard whole-file digest. For a file up to 8 MiB, Files has this checksum from upload. Larger uploads record a digest of the ordered binary part hashes. Files computes the standard checksum and the multipart digest together, and offers the standard checksum after a match. File verification identifies matching bytes. It cannot certify authorship, safety or the intent behind a change.

The comparison requires permission to download, copy and use offline. Switching away clears the result. If the version is an encrypted envelope, the comparison checks its encrypted bytes.

### Finish a download after closing the browser

This option appears for eligible multipart versions over 8 MiB with a saved list of checksums, when the browser supports both file and folder pickers.

1. In **Details → Verify file**, open **Resume after closing this tab**. Select **Choose progress folder** and select a private folder on this device. Leave space for both the encrypted parts and the final copy, about twice the file size.
2. Choose **Download and verify**. Save the finished copy under an unused name outside the **Admetos download** subfolder. If the transfer stops, keep that subfolder. You can cancel the current attempt or close the browser.
3. To resume, sign back in as the same person. Open the same version, choose the same progress folder or its **Admetos download** subfolder and select **Download and verify** again. Files checks access, verifies each part and only requests missing or damaged ranges. Select a new, empty destination for the finished copy.
4. After the final check, delete the encrypted parts from your device. They remain there even after signing out or cancelling. Files leaves existing nonempty files untouched.

The saved parts need both the matching version and current access. The browser keeps no persistent key or folder handle. If the version is removed or an administrator rotates the service secret, saved progress may no longer work. Select **Use this tab only** to download without saving additional parts. If the browser blocks the save picker, use the versioned download link and compare the local copy afterward.

## Transfer and storage policy

The existing service defaults apply. They are defined in `packages/contracts/src/drive.ts`.

| Setting | Value |
| --- | --- |
| Personal / team quota ceiling | 10 GiB / 100 GiB |
| Included storage | 1 GiB per workspace |
| Existing price above the included amount | USD 0.02 per GiB-month, based on daily peak usage |
| Storage protocol ceiling / part size | 5 GiB / 8 MiB |
| Production file limit with the bundled scanner | 512 MiB or a lower operator limit |
| Folder upload batch | 2,000 files at once, nested within the service's depth of 32 including the root |
| Browser concurrency | Two files, up to three parts per file |
| Open transfer | 24 hours from initiation |
| Trash retention | 30 days |
| Ordinary version history | 50 recent versions per file. Edit-link revisions are pruned separately. |

The **Storage** panel and the upload menu show the current per-file limit. In production the maximum is the smaller of the scanner limit and the storage protocol ceiling. A 5 GiB local storage test does not validate a 5 GiB managed scan.

An open transfer reserves its entire size. Uploads continue while you visit other Admetos panels.

- In the **Uploads** tray, the lighter bar shows bytes sent by your browser. The darker bar and confirmed count show what Files can resume. A file is ready when it says **Uploaded**.
- On longer transfers the tray estimates speed and time left from recent progress. Retry, pause and connection changes can reset the estimate. Finishing, safety checks and saving may take longer.
- Choose **Pause all** to stop starting new work. Parts already in flight can finish. If all parts arrived while pausing, use **Resume** to finish saving. **Resume all** continues paused items. **Retry failed** retries eligible failures.
- **Cancel all** shows how many uploads it will stop. It leaves completed files and uploads added after you opened the review alone. Choose **Keep uploads** or press Escape to go back.

If the safety service is interrupted after receiving a new file, the upload tray can show **Review safety check**. Choose that link or go to **Storage → Unfinished uploads**. Files keeps all received bytes private against the same reservation. The file stays out of search, previews and shared folders. Review the destination and audience, then choose **Retry safety check → Check and save**. You can also check several eligible files together. Each one must pass a full scan. There’s no need to send the original again.

Only the original uploader can retry. After an interruption, the next retry starts at 15 seconds and backs off on later attempts. Files allows up to five retries within the original upload window. You can discard a waiting upload to release the space immediately. A blocked upload is removed. If the original sharing changed, discard and choose the file again. Replacements keep the previous version and require a fresh upload after an inspection failure. Public requests have their own review queue.

To recover a queued upload after losing the tab, use **Storage → Unfinished uploads → Choose original**. To recover several uploads, use **Review originals** or **Find in folder** in the same section. Files considers the latest 20 open reservations. It matches names and sizes on the device. Unrelated files and local folder paths stay on the device. Choose an ambiguous match individually. If no part arrived before the interruption, confirm the original yourself. Files that never received a reservation normally need a new upload.

To keep waiting files as part of a folder upload, leave **Resume this folder after a restart** selected. This option appears for a single folder with at least two files when its paths fit unchanged. You can still keep both top-level folders if the destination has a matching name. Split paths, mixed top-level selections and encrypted uploads do not offer folder recovery. Before sending bytes, Files stores the final top folder name, counts, total size, a combined salted fingerprint and progress for up to 24 hours. A workspace allows each uploader 12 active folder recoveries and 256 unexpired records. Only files that start reserve space.

Open **Storage → Unfinished folders → Review folder**, then choose the original folder again. Drop it if it includes empty folders. The browser compares relative paths, sizes, modification times and samples from the beginning and end of each file. This catches common substitutions but cannot establish the identity of every byte in a large file. No local directory handle or list of waiting file names is saved. Check the audience, individual paths, remaining upload size and storage estimate before continuing. Files verifies all saved parts of selected reservations. A renamed, moved, trashed or newly shared branch can block the review. Once the review succeeds, previous tabs cannot add new files to that batch. Completed or canceled items stay out of the queue. Deselecting a file leaves it available for later. **Forget folder** removes the recovery information. Existing files remain, and partial uploads can still be resumed or discarded separately.

The picker checks acknowledged parts in order using one part of memory at a time. The server requires the original uploader, workspace, current session review, a writable destination and the same part revision. Each review covers the destination and inherited access. Files checks these again when publishing. A change can prevent resuming or publishing. A fresh handle invalidates old ones. Stopping the review leaves queued uploads running. Discarding a transfer releases its reservation. Personal recovery excludes programmatic uploads, links, requests and in-place version edits.

The in-app player and public folder viewer start large audio and video responses with a 2 MiB R2 read. Further reads grow to 8 MiB, 32 MiB and then at most 128 MiB. The player receives one continuous response for exactly the requested range. A seek can cancel the active read. The service checks the R2 version between reads. A complete 5 GiB playback without seeks uses at most 43 R2 reads. An ordinary single-file download uses one.

With the private renderer, signed-in viewers can choose **Quality** on eligible videos. Playback starts with **Original**. Choose **Auto** to let the player step down to 480p or 240p when a read stalls, the browser reports limited bandwidth or data saving is enabled. Connection estimates stay in the browser. Auto only switches to a smaller copy and never increases quality on its own. A resolution change can still use extra data if the browser has already buffered the original. For a fixed limit, choose **Up to 480p** or **Up to 240p**. The service preserves the aspect ratio and avoids enlarging small sources.

If your browser cannot play the original, choose **Play as MP4** on eligible videos. Files requests a private preview up to 480p for this version. This works with supported AVI, Matroska, WebM, Ogg, MP4 and QuickTime videos up to 128 MiB and four minutes long. Playback still requires an MP4 decoder. **Download** always gives you the original format.

You can cancel a pending switch, retry a failed conversion or go back to **Original**. The player preserves your place and speed across a change. A browser may require another press of Play. Each playback copy uses the same version and access rules as the source. An access or decoding error stops automatic changes. Download always returns the original.

Storage accounting follows distinct R2 objects. Identical content may share an object across versions or copies. Removing one reference only releases the bytes when the final reference disappears. Retaining earlier versions or sending items to trash can therefore leave usage unchanged. Interrupted R2 and search cleanup is recorded in D1 for retry.

## Integration for linked products

For registration, product-specific actions, save-back and change feeds, follow the [linked product guide](files-products.md). Use `@admetos/sdk/files` from a registered web product. The picker opens the same Files panel. Call it from a user gesture on a registered HTTPS origin. Pass the app's manifest id and the active Accounts workspace id.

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
