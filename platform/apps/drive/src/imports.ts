import type { ImportCommand, ImportReplies, ImportVerdict } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, canWrite, type Person } from "./core/identity.js";
import { organize } from "./organize.js";

// A user's own content only. Never answer a checksum probe about another
// person's private files or a workspace/team where the caller is a member.
// No path, foreign email, grant or source metadata is persisted by review.
export async function handleImports(d: Drive, p: Person, a: ImportCommand): Promise<ImportReplies[keyof ImportReplies]> {
  if (p.guest || !canRead(p) || !canWrite(p) || p.userId !== a.actor.person || p.orgId !== a.actor.workspace)
    throw new DriveError("forbidden", "Return to the account where you started the import");
  const scope = [p.orgId, p.personal ? "workspace" : "private", p.personal ? "" : p.userId];
  if (a.op === "compareImport") {
    const rows = await d.db
      .prepare(
        `SELECT EXISTS(
      SELECT 1 FROM file f WHERE f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.trashed_at IS NULL AND f.scan='clean'
        AND f.sha256=json_extract(j.value,'$.sha256') AND f.bytes=json_extract(j.value,'$.bytes')
   ) present FROM json_each(?4) j ORDER BY CAST(j.key AS INTEGER)`,
      )
      .bind(...scope, JSON.stringify(a.items))
      .all<{ present: number }>();
    return rows.results.map((r) => r.present === 1);
  }
  if (a.op === "importShortcut") {
    if (a.location === a.target) throw new DriveError("invalid", "A folder cannot point to itself");
    const found = await d.db
      .prepare(
        `SELECT count(*) n FROM (
       SELECT id FROM folder WHERE id IN (?4,?5) AND org_id=?1 AND space_kind=?2 AND space_ref=?3 AND trashed_at IS NULL
       UNION ALL SELECT id FROM file WHERE id=?5 AND org_id=?1 AND space_kind=?2 AND space_ref=?3 AND trashed_at IS NULL AND scan='clean'
   )`,
      )
      .bind(...scope, a.location, a.target)
      .first<{ n: number }>();
    if (found?.n !== 2) throw new DriveError("not_found", "Import target unavailable");
    return (await organize(d, p, { op: "bookmark", location: a.location, ids: [a.target] })) as ImportReplies["importShortcut"];
  }
  // Check both ancestry and live access. Resuming into a shared or moved
  // folder requires new review. Keys supplied by a local receipt confer no
  // authority and do not cause any response to contain file metadata.
  const rows = await d.db
    .prepare(
      `WITH RECURSIVE
   requested(i,id,name,parent,version,bytes,digest) AS (
    SELECT CAST(key AS INTEGER),json_extract(value,'$.id'),json_extract(value,'$.name'),json_extract(value,'$.parent'),
     json_extract(value,'$.version'),json_extract(value,'$.bytes'),json_extract(value,'$.sha256') FROM json_each(?4)
   ),
   actual(i,id,name,parent,version,bytes,digest,scan) AS (
    SELECT r.i,f.id,f.name,f.folder_id,f.version_id,f.bytes,f.sha256,f.scan FROM requested r CROSS JOIN file f
      WHERE f.id=r.id AND f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.trashed_at IS NULL AND f.scan IN ('clean','pending')
    UNION ALL SELECT r.i,f.id,f.name,f.parent_id,NULL,NULL,NULL,'clean' FROM requested r CROSS JOIN folder f
      WHERE f.id=r.id AND f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.trashed_at IS NULL
   ),
   path(i,id,parent) AS (
    SELECT i,id,parent FROM actual UNION
    SELECT p.i,f.id,f.parent_id FROM path p JOIN folder f ON f.id=p.parent
     WHERE f.org_id=?1 AND f.space_kind=?2 AND f.space_ref=?3 AND f.trashed_at IS NULL
   )
   SELECT CASE WHEN a.id IS NULL OR NOT EXISTS(SELECT 1 FROM path p WHERE p.i=r.i AND p.parent IS NULL) THEN 'unavailable'
    WHEN EXISTS(SELECT 1 FROM path p JOIN share s ON s.target_id=p.id AND s.org_id=?1 WHERE p.i=r.i AND (s.expires_at IS NULL OR s.expires_at>?5))
    OR EXISTS(SELECT 1 FROM path p JOIN files_anchor l ON l.root=p.id WHERE p.i=r.i) THEN 'shared'
    WHEN a.parent IS NOT r.parent OR a.name<>r.name OR a.version IS NOT r.version OR a.bytes IS NOT r.bytes OR a.digest IS NOT r.digest THEN 'changed'
    WHEN a.scan='pending' THEN 'pending' ELSE 'verified' END AS verdict
   FROM requested r LEFT JOIN actual a ON a.i=r.i ORDER BY r.i`,
    )
    .bind(...scope, JSON.stringify(a.items), d.now())
    .all<{ verdict: ImportVerdict }>();
  return rows.results.map((r) => r.verdict);
}
