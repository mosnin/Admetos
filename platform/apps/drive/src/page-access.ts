import { DRIVE_MAX_DEPTH, type FileLibraryRole, type DriveRole } from "@admetos/contracts";

export type PageAccess = {
  id: string;
  known: string | null;
  deleted_at: number | null;
  member: FileLibraryRole | null;
  departed: string | null;
  grant_role: DriveRole | null;
};

// Both discovery and the final direct/inherited check need the current
// membership, including revocations and archived grant-giving teams.
// ?1 = organization, ?2 = user, ?3 = instant, alias s = share.
export const currentGrant = `s.org_id=?1 AND (s.expires_at IS NULL OR s.expires_at>?3) AND (
 (s.grantee_kind='person' AND s.grantee_id=?2) OR (s.grantee_kind='workspace' AND s.grantee_id=?1)
 OR (s.grantee_kind='team' AND s.grantee_id IN (
   SELECT m.team_id FROM team_member m JOIN team t ON t.org_id=m.org_id AND t.team_id=m.team_id
   WHERE m.org_id=?1 AND m.user_id=?2 AND t.deleted_at IS NULL)))`;

// Prepared in the same D1 snapshot as the content rows. This query resolves
// facts, never the final decision. levelOn applies the same archive, role
// ceiling and ownership rules as an individual open. No page cache can
// survive a request or be used as authorization to fetch the file body.
export const agentGrant = `s.org_id=?1 AND s.grantee_kind='agent' AND s.grantee_id=?2 AND (s.expires_at IS NULL OR s.expires_at>?3)`;
const accessSql = (grant: string) => `WITH RECURSIVE
 ids(picked_id) AS (SELECT DISTINCT value FROM json_each(?4)),
 selected(id,parent,kind,ref) AS MATERIALIZED (
   SELECT id,folder_id,space_kind,space_ref FROM ids CROSS JOIN file WHERE id=picked_id AND org_id=?1
    AND space_kind<>'workspace' AND (space_kind<>'private' OR space_ref<>?2)
   UNION ALL SELECT id,parent_id,space_kind,space_ref FROM ids CROSS JOIN folder WHERE id=picked_id AND org_id=?1
    AND space_kind<>'workspace' AND (space_kind<>'private' OR space_ref<>?2)
 ),
 path(root,id,parent,depth) AS (
   SELECT id,id,parent,0 FROM selected
   UNION ALL SELECT p.root,f.id,f.parent_id,p.depth+1
    FROM path p JOIN folder f ON f.id=p.parent WHERE f.org_id=?1 AND p.depth<=${DRIVE_MAX_DEPTH}
 ),
 level(root,role) AS (
   SELECT p.root,CASE max(CASE s.role WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END)
     WHEN 3 THEN 'editor' WHEN 2 THEN 'commenter' WHEN 1 THEN 'viewer' END
   FROM path p CROSS JOIN share s WHERE s.target_id=p.id AND ${grant} GROUP BY p.root
 )
 SELECT n.id,t.team_id known,t.deleted_at,tm.library_role member,d.user_id departed,l.role grant_role
 FROM selected n LEFT JOIN level l ON l.root=n.id
 LEFT JOIN team t ON n.kind='team' AND t.org_id=?1 AND t.team_id=n.ref
 LEFT JOIN team_member tm ON tm.org_id=t.org_id AND tm.team_id=t.team_id AND tm.user_id=?2
 LEFT JOIN departed d ON n.kind='private' AND d.org_id=?1 AND d.user_id=n.ref`;

export const pageAccess = accessSql(currentGrant);
export const agentPageAccess = accessSql(agentGrant);
