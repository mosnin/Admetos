# Offline work in Admetos Files

## Prepare before disconnecting

1. In **Files**, open the actions menu on an item and choose **Make available offline**. Check the account, file size and remaining space.
2. Choose **Save in this tab**. Wait for confirmation. Repeat for other files you need.
3. Open **Offline** in Files to check which versions are ready, how much space they use and when they expire. Keep this Admetos tab open.

A saved copy works for up to eight hours. Earlier grant and device approval expirations take precedence. Reloading, closing the tab, signing out or switching accounts removes the copies and queued changes. The browser can also end a tab to recover memory. Save important work to Files before leaving.

## Work without a connection

Choose **Open offline files** and open a prepared copy. Images, audio and video use the browser’s local decoders. Supported documents, spreadsheets, slides, PDFs, tables and ZIP directories use local readers. Other formats can be downloaded when their access policy permits it. A separate download leaves Admetos and follows the device’s storage policy.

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

See the [offline browser checks](../../e2e/files/offline.mjs), [cold Office and PDF exercise](../../e2e/files/offline-office.mjs) and [permissions and concurrency tests](../../apps/web/test/offline-files.test.ts).
