# Offline work in Admetos Files

## Prepare before disconnecting

1. In **Files**, open an item’s menu or **Folder actions**. For a selection of files and folders, choose **Organize**. Choose **Make available offline**.
2. Check the account and projected space, including any queued edits. Choose the files to keep and select **Save in this tab**. Wait for the result for each file. **Stop** keeps completed files. Use **Review again** after an interruption or permission change.
3. Open **Offline** in Files to check which versions are ready, how much space they use and when they expire. Keep this Admetos tab open.

Folder review follows visible subfolders once, skips shortcuts and restricted branches and counts each file once. It checks up to 1,000 entries across 50 folder pages. A partial review or a selection over the limit starts with no files selected. Open smaller folders for the rest. Search by file or folder name in a long list. **Select what fits** and **Clear matches** preserve selections outside the search.

Files checks the version, name, parent, account and current access before and after downloading. Existing copies and queued edits stay intact during a folder review. A folder added later or a new revision needs a separate save. **Download only** means this tab can supply a copy but cannot display the format offline.

A saved copy works for up to eight hours. Earlier grant and device approval expirations take precedence. Reloading, closing the tab, signing out or switching accounts removes the copies and queued changes. The browser can also end a tab to recover memory. Save important work to Files before leaving.

## Work without a connection

Choose **Open offline files** and open a prepared copy. Images, audio and video use the browser’s local decoders. Supported documents, spreadsheets, slides, PDFs, tables, Jupyter notebooks, ebooks, saved emails and archives use local readers. Choose **Find** to search a text file. Inspect code and Markdown, choose **Preview HTML** for a static view of a web page or choose **Preview SVG** to inspect a drawing. Scripts and remote content stay disabled.

Use the arrows below the preview to browse other items saved in this tab. You can also use the left and right arrow keys when viewing a saved photo. Zoom in or rotate the picture without changing the file. For a saved recording, use playback speed, skip ten seconds or choose a **Scenes** thumbnail to seek. Playback uses the local codec and the original bytes. Online captions, discussion markers and saved playback positions require a connection.

Open a saved archive or an email attachment to read supported files inside it. The tab prepares those viewers while connected. You can download a member to your device. To extract files into private cloud storage, reconnect and open the original in Files. Other formats can be downloaded when their access policy permits it. A separate download leaves Admetos and follows the device’s storage policy.

| File | What you can change |
|---|---|
| UTF-8 text, code, Markdown and delimited tables | Edit the source text. The editor preserves consistent CRLF endings. |
| DOCX, XLSX and PPTX created in Files | Use the native private editor. You can write, calculate formulas and edit slides. Insert local pictures while offline. |
| Other compatible Office Open XML packages | Update supported text runs and literal cells. Protected, signed or complex packages may require a desktop editor. |
| Compatible PDF forms | Use **Fill form** to update supported text fields, checkboxes and single-choice answers. Scripted, signed and encrypted forms have restrictions. |

Use **Edit offline** or **Fill form**. Choose **Queue changes** to save a revision in this tab. Reopen it to continue editing, view the original, discard the edits or review the result. Merely typing leaves work in the editor window. Offline drafts stay separate from the seven-day cloud drafts. Other editors cannot see them.

## Reconnect and publish

Access is checked again when the connection returns. A failed check locks the offline list until verification succeeds. Work in an open editor is paused during a recheck. Expired access, loss of offline permission, a missing original version or sign-out can remove a queued draft.

Choose **Review**, then open the edited file. Use **Save version** if the original is still current and you can edit it. If a newer version exists, review **Save private copy** to keep both. This option requires current permission to make a copy. Check the destination, storage and charge information before confirming. Uploads use the signed-in Files path, version checks, inspection and storage limits. After saving, prepare the new version again to keep working offline.

## Limits and implementation

- Up to 24 files, 32 MiB per original and 96 MiB total including queued bytes and encryption overhead. The meter counts the encrypted buffers. Browser rendering and calculation memory are separate.
- Text edits are limited to 4 MiB, Office packages to 24 MiB and PDF files to 32 MiB offline. Format-specific limits still apply.
- Content buffers use authenticated encryption with a non-exportable session key and bind the workspace, person, file, version and original or draft purpose. File names and dates remain available for the in-memory list. An open editor necessarily handles plaintext.
- The tab loads reader and editor modules while preparing the copy. A local calculation worker runs a test formula for an editable XLSX file. PDF forms reuse a prepared PDF worker. Failed preparation does not mark the item ready.
- The authenticated shell retains no persistent offline file store. The design follows [ADR 0050](../adr/0050-the-admetos-app.md). Desktop access and folder sync have [separate controls](files-sync.md).

See the [offline browser checks](../../e2e/files/offline.mjs), [archive member previews](../../e2e/files/offline-members.mjs), [folder preparation and cancellation](../../e2e/files/offline-batch.mjs), [cold Office and PDF exercise](../../e2e/files/offline-office.mjs) and [permissions and concurrency tests](../../apps/web/test/offline-files.test.ts).
