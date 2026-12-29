# Editing together in Files

## Start from the saved file

1. In **Files → New**, choose **Document · Word**, **Workbook · Excel** or **Presentation · PowerPoint**. Save the file once. A Markdown or plain text file can also be a starting point.
2. In **Share**, give another workspace member edit access. A link to the item respects its current permissions.
3. Both people open the same saved version in Files. Choose the editor for that format, then **Edit together → Join session** before changing anything. Starting a private draft or opening a file does not join a session.
4. Watch the names, cursors and sync status. In an Office editor, use **Save version → Save for everyone**. In text or Markdown, choose **Publish version**. Review any changes that arrived during confirmation.

The Office editors can reopen files created in Admetos with their editable source intact. When a different application rewrites that source or the package no longer matches it, Files keeps the original available. Use the compatible viewer, edit a converted copy after reviewing the limitations, or choose an approved external editor. An uploaded Office extension alone never makes a file eligible for native shared editing.

## What other people see

People who join this version can see each other's names, positions and unsaved changes. A late joiner to a native Office session receives temporary edit history, including content subsequently removed in that session. Avoid entering anything the other editors should not see. A private draft is separate. Existing drafts and imports stay out of live sessions. A participant can publish the shared changes as an ordinary version under their account, subject to access, file locks, scanning, content restrictions, the unchanged base version and available storage.

| Editor | Concurrent changes | Recovery |
|---|---|---|
| Document | Rich-text transactions rebase through intervening changes. Peer carets are displayed outside editable text. | If another person removed an edited section, review before giving up local edits. |
| Workbook | Changes to distinct cells merge. Formula evaluation runs locally after each merge. | Review competing values in the same cell. Finishing an incomplete formula resumes sync. |
| Presentation | Independent objects and speaker notes merge. | Conflicting positions, object edits and changes to slide order may need a decision. |
| Text and Markdown | CodeMirror maps cursors, local history and pending edits through other people's changes. | Files preserves a UTF-8 byte-order mark and consistent LF or CRLF line endings. |

In workbooks and presentations, shared updates restart local undo history to prevent an undo overwriting another editor's work. **Review changes** shows the overlap. **Keep mine** and **Use shared changes** apply the choice to all overlaps while preserving independent edits where possible. If the structures are incompatible, save a separate copy to keep the local version.

## Reconnect or finish

- While disconnected, keep the tab open. A confirmed network reply is required to publish. After a short interruption the browser retries against the same session. Lost acknowledgements cannot duplicate an accepted edit.
- If another editor publishes while you are offline, **Open latest** lets you keep a private recovery draft first. **Save as…** takes a separate copy through the regular destination review. The earlier version is never replaced silently.
- If editing access ends, the session stops. Saving, copying and restoring a draft require current permission. Offline clients discover changes to permission when they reconnect.
- After publication, reopen the file to begin the next session. Closing the last editor without publishing can end the session. In-memory changes can also disappear if the service restarts. Wait for **Private draft saved** or save a version before closing.

## Operating limits

The Files Worker uses the private `LIVE_TEXT` Durable Object binding for separate rooms keyed by workspace, file and version. Rooms hold temporary edits in memory and never write them to Durable Object storage. Files stores completed versions and private drafts through its existing D1 and R2 paths. No session ticket or operation belongs in analytics.

- Up to 24 simultaneous tabs per session and six tabs per user. An inactive ticket expires after three minutes. Presence disappears earlier.
- Live text accepts up to 128 KiB. The larger private editor is available for longer files.
- Office sessions allow up to 10,000 accepted batches, 12 MiB of edit history, 6 MiB per encoded edit and 64 distinct contributors over the session. Editor-specific document limits also apply. The publication lock expires after two minutes. A quota or scan failure leaves the saved base version intact.
- Private recovery drafts expire seven days after the last edit. Limits are 12 drafts, 9 MiB each and 40 MiB total per person in the workspace.

See [the end-to-end exercise](../../e2e/files/coedit.mjs), [editor convergence tests](../../apps/web/test/office-collaboration.test.ts) and [membership and ordering tests](../../apps/drive/test/coedit.test.ts).
