# Bringing an export into Files

Use **Files → New → Import from Drive** in the Admetos workspace that should hold the copies. This is a one-time transfer. Google stays disconnected. Files never fetches a link from the export and never changes or deletes anything at the provider.

1. Export Google Docs, Sheets and Slides as DOCX, XLSX, PPTX, PDF or an open format. A local `.gdoc`, `.gsheet` or `.gslides` stub contains a pointer. Files lists stubs for review and skips them.
2. Choose up to 20 independent Takeout ZIPs together or select the extracted Drive folder. For ZIPs, Files looks for `Takeout/Drive/` or `Drive/`. If selecting a folder called `Takeout`, Files reads only its `Drive` subtree. When selecting any other folder, check that it contains only the items you intend to copy.
3. Review the new private folder, destination account, files, subfolders, shortcuts, warnings, possible charge and skipped items. The dry run reads data on this device. It sends file lengths and SHA-256 checksums to Admetos to compare with clean files in your own library. It creates no folders, files, reservations or grants.
4. Save a report before the transfer if you want a record of the dry run. Review **Matches & renames**. Identical names with different contents receive a number. A repeated path with identical contents is skipped. You can also skip files whose content already exists in your library.
5. Choose **Start import**. Keep this tab open to pause and resume. The account upload limits, virus scanner, storage reservations and version checks also apply here. An unverified copy stays marked for review. Ending a transfer leaves completed copies in place.
6. Download the final JSON report. Keep it private because it contains paths, account and item identifiers, sizes and checksums. It omits upload credentials, external email addresses and permissions. **Verify a previous import report** compares each submitted file and folder receipt to current metadata, including its parent, name, owner space, sharing state, version, size and server checksum when applicable. This check can detect a moved, shared, changed, quarantined or removed copy. It cannot establish that an edited report is complete or the source export is authentic.
7. Compare the counts and review errors against the original export before changing your source of truth. Keep the export for recovery. Invite colleagues explicitly in Files when ready. Permissions, signatures, comments and earlier versions at another provider are outside this transfer.

## Limits and special cases

- Each batch accepts up to 2,000 source entries, up to 2,000 nested folders and 8 GiB of uncompressed data. Respect the account’s current storage, pricing and scanning ceilings.
- A single file can be up to 5 GiB, subject to the current upload limit. The managed scanner defaults to 512 MiB. Files checks the limit before expanding a large ZIP entry. You can import large files directly from the ZIP.
- For entries larger than 8 MiB, Files reviews one 8 MiB part at a time. It checks the whole file and the ZIP checksum before offering to import it. During transfer it checks each part against the review and checks the ZIP checksum again before publishing. After a pause, decompression starts from the beginning, but only missing parts are sent. Keep the original ZIP available until the transfer finishes.
- Encrypted entries, symbolic links, unsafe paths, missing local targets and checksum mismatches are excluded. A structurally unsafe archive can stop the whole review. Empty directory entries from ZIPs are preserved. A browser’s folder picker generally provides only files and their paths.
- Paths are normalized to Unicode NFC. Rename folders that differ only by case before importing. Multiple archives can contain the same folder. The importer merges these paths within the new private copy only.
- Personal accounts import into **My files**. Team members import into **Only me**. Export owner hints can be missing or wrong. A different address starts excluded. Opt in only for material you have permission to keep. Use Files sharing after import to establish a new audience.

## Optional metadata

A Takeout export is not guaranteed to contain a complete provider ID map. Files recognizes a sibling named `filename.metadata.json` or a recognizable Drive file record in `filename.json`. Alternatively, select **Export types and optional metadata** before choosing the source and supply a UTF-8 JSON index under 4 MiB. Paths must exactly match entries relative to the chosen Drive subtree. Each path must occur once.

```json
{
  "files": [
    {
      "path": "Reports/Plan.docx",
      "id": "doc-42",
      "owners": [{"emailAddress": "owner@example.org"}]
    },
    {
      "path": "Projects/Plan.gshortcut",
      "shortcutDetails": {"targetId": "doc-42"}
    }
  ]
}
```

The report stores the whole-file SHA-256 in each source row. The receipt uses the Files storage checksum, the same value through 8 MiB and SHA-256 of the ordered binary part hashes above 8 MiB. The optional `sha256Checksum` is a 64-character hexadecimal checksum of the exported bytes. An incorrect value excludes the entry. A local shortcut is added only if its ID resolves unambiguously to an included and verified file or folder. The destination bookmark is personal. Missing targets, shortcut chains, unsupported stubs and external links never cause a network fetch.
