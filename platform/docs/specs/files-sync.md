# Sync a computer folder with Files

Open the destination folder in **Files**, then choose **Sync folder**. Pick a computer folder you trust and give the pair a recognizable label. When you reconnect, choose the same folder again. A pair remembers the last matched versions. It cannot identify a local folder after you close the window.

## Review each run

1. Choose the direction for this run. You can back up to Files, receive changes on the computer or do both. Backups only need read access to the computer.
2. Exclude names or extensions separated by commas, such as `scratch, *.tmp`. Use up to 20 rules. Hidden items, common credential files, system folders and the local recovery folder are skipped. Launchers and unsafe names are blocked. These rules cannot identify every secret. Review the actual list before transferring.
3. Compare the folders. Review the direction, destination, access, transfer size and storage needed. A new upload inherits its folder’s audience. Replacing a file creates a new version. A download remains on this computer after sign-out.
4. Select individual changes or use the suggested set. A missing file never authorizes deletion. Decide separately whether to restore a missing device file. If the Files copy disappeared, the device copy stays on the computer. Duplicate names, ambiguous capitalization and file versus folder mismatches need manual attention.
5. When both copies changed, **Keep both** saves the computer version under a new name on both sides and downloads the Files version under the original name. Choosing the Files version over a local edit first saves the earlier local contents in **Admetos recovery** inside the computer folder. Check those files before removing them.
6. Review and confirm. Changes apply one item at a time. If a transfer stops, earlier successful items remain. Compare again before retrying. Optional checks run every minute while the window is visible. Transfers always need review.

**Pause** stops new work on that pair. **Disconnect** clears the remembered matches and leaves both folders intact. Before switching computers, close the window and check any files you saved locally.

## Respond to an alert

Unusual encrypted names, unexpected binary contents in common text files and many changes or disappearances together can pause a pair. These checks can miss attacks and can also flag legitimate bulk edits. Files blocks the suspicious entries and requires manual review. Never resume on a device you suspect is compromised.

1. Isolate and check the affected computer. Keep the pair paused.
2. Use **Open file recovery** from a trusted session. Choose the affected files and the last safe time. Check each proposed version, storage and permissions before restoring. Recovery writes new revisions and depends on retained history. Restore trashed files separately.
3. Compare with a clean folder and review each change. Use the device recovery copies only after checking their contents. Keep a separate backup for versions outside the retention window.

## Read a folder on demand

Choose **Folder actions → Connect to computer** to browse a single Files folder from a WebDAV client. Enter a name for the computer and select 1, 8 or 24 hours. Confirm that you trust the computer. Enter the server address, username and temporary password in the client. Only this setup dialog shows the password. Never use your Admetos password here. Clear the clipboard if you copied a value.

In Finder, use **Go → Connect to Server**. In File Explorer, look under **This PC → Map network drive**. Windows requires an available WebDAV client. Some file managers expect write or locking support or apply their own file size limits. A read-only WebDAV client such as rclone can also list folders and fetch individual files. Editing, renaming and moving items stay in Files. Use **Sync folder** to review two-way changes.

Open **Files settings → Devices and transfers → Desktop connections** to refresh status and disconnect. The last successful request or error may take up to five minutes to update. A computer can retain files after access ends. Eject the folder, remove saved credentials and check the client's cache. When a temporary password is lost, disconnect that entry and create a new connection.

- Personal accounts allow connections by default. Workspace owners and admins can enable access, review labels and disconnect computers. Turning off workspace access revokes all its connections. Approved-session-only and blocked download or offline policies prevent delegation. The originating Admetos session, membership, folder boundary, content checks and download, copy, offline and external rules apply to reads.
- The reader exposes the active, scanned revision. It skips limited folders, shortcuts, launchers, hidden and common credential files, unportable names and unavailable entries. These name checks cannot detect every secret. A suffix distinguishes duplicate or case-equivalent names. Different clients can normalize names differently.
- Each workspace allows 6 active connections per person and 100 total. Choose a smaller folder when a directory exceeds 1,000 entries, 24 path levels or 1,500 decoded path characters. Only depths 0 and 1 are supported for each WebDAV listing. A client can walk these folders recursively. Refresh the list if a request fails after an access or folder change.
- Worker and rclone tests cover protocol behavior on loopback. Finder, Windows WebClient, operating system credential prompts and physical device caching still require testing on those systems.

## Folder sync limits

Folder sync uses the browser File System Access API in a secure context. Synced files are ordinary local files. Sync runs in the open Files panel and does not install a background service or a native placeholder provider. Browsers without a directory picker can still upload a folder once or download a ZIP. Files has no remote wipe control over saved copies.

- Each side allows 2,000 entries, 24 path levels and 8 GiB. A single file is limited to 5 GiB and any lower workspace or scanner limit. Storage, version and transfer policies continue to apply. Closed or expired transfers can require a fresh comparison.
- Pairs are scoped to one user, workspace and folder. The service stores a label, state, timestamps, hashes of matched relative paths and the corresponding cloud version references and digests. Path hashes can be guessable. Folder handles remain in the tab. Up to 10 pairs per folder, 50 per user in a workspace and 4,000 path checkpoints per pair are allowed. The cleanup worker removes inactive pairs after 90 days.
- App folders, limited folders and another user’s private folders are excluded. Export and offline session controls, file policies, locks and current access are checked. Staged local writes validate the incoming digest and recheck for local edits before closing. Avoid simultaneous edits by other desktop programs during a sync. Uploads check the reviewed folder, version, path, pair state and access again when publishing.
- Browser tests use a temporary Chromium origin-private directory with real file handles and streams. Native permission prompts, removable disks, provider-specific filesystems and OS locking need separate device testing.

## Edit a checked-out document on a computer

In **Files → Details → Check out**, enter the reason and choose a duration. When available, select **Edit on computer**, choose a new filename and keep the viewer open. Open the file in your preferred desktop program and save it in place. Return to the same viewer and choose **Review local changes**.

This option uses a secure browser’s `showSaveFilePicker` and covers DOCX, XLSX, PPTX, ODT, ODS, ODP, PDF, text, Markdown, CSV, TSV, PNG, JPEG and WebP. It checks the workspace’s download, copy and offline restrictions. The browser remembers a single file handle in the current viewer. It streams the selected version, checks the saved bytes and compares local content on request. There is no automatic upload. A user can cancel review, check in the changes, or save a separate private copy. Saving a separate copy leaves the check-out active.

**Forget local file** and closing the viewer discard the handle. An ordinary copy stays on the computer. Remove it there when finished. If the browser lacks picker support, the viewer closes, or a desktop editor replaces the file handle, use **Download checked-out version** and **Check in new version**. For any downloaded file, use a trusted editor and keep active content disabled unless its origin is known.

Migration `0066_checkout.sql` pins an upload to the exact check-out at reservation and checks the same lock token, holder, expiry and base at publication. The same editor taking another check-out gets a different token. Failed publication leaves the last published version in place and releases reserved storage. New versions end the check-out atomically.
