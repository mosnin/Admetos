# Poggle build context

Accounts can display a private snapshot under Products → Poggle → Open build context. The link is available only to a verified platform owner in a personal workspace they own. The server selects a single box using the signed in subject and the workspace after checking membership. An account change, missing grant or missing snapshot never falls back to another box.

The snapshot is a reading and export surface. It grants no app installation, agent execution, release verdict or OAuth access. The standalone Poggle application still needs its own database, configuration and sign in checks.

## Storage

Bind a separate D1 database as `POGGLE_CONTEXT` on Accounts only in an environment running this pilot. Keep notes, exports and identifiers out of the repository, public assets and account database. Missing binding disables the reader. Keep the usual Accounts bindings, assets and secrets when updating the Worker. The schema for the separate database is

```sql
CREATE TABLE IF NOT EXISTS poggle_boxes (
  organization TEXT NOT NULL,
  subject TEXT NOT NULL,
  revision TEXT NOT NULL,
  collection TEXT NOT NULL CHECK(json_valid(collection)),
  archive TEXT NOT NULL,
  PRIMARY KEY(organization, subject)
);
```

## Refresh

1. Recheck private source permissions. Keep engineering summaries, the next check and links to the original Space pages. Exclude customer records, raw chats, credentials and personal notes.
2. Prepare a Poggle box ZIP with a version 1.1 manifest, a Markdown file per note and a SHA256 digest of each body after stripping the export title and summary. The projection is a JSON object with a display date and a notes array. Each note has a stable slug, title, area (Platform, Products or Pro), summary, next and sources. A source has a title, canonical Space page URL and numeric revision. Use zero for the original record.
3. Run the Poggle ZIP parser and path validation. Compare every note, source link and content digest with the projection. Keep the export small enough for a single D1 row alongside the projection and the base64 expansion of the ZIP.
4. Store the ZIP as base64 in archive, projection in collection and the hex SHA256 of the complete ZIP in revision. Bind the exact owner and personal workspace. Insert the first snapshot with conflict protection. For refresh, retain the previous export privately and update atomically only when owner, workspace and expected revision all match. Stop on conflict. Compare both digests after reading back.
5. Run the Poggle, dashboard, installation, administration and sign in tests in Accounts. Check the authenticated list, search, source links and exact export in a disposable workspace. Check guest behavior at the public edge. Only the authorized owner can confirm their own live session.

## Recovery

Roll back the Worker or omit the optional binding to disable access. Retain the private database for recovery. Restore the standalone application against its existing data and verify its migration history before importing. Use an empty private target box, reconcile count and digests, and record its identity before a retry. Check who can read that box before sharing any link.
