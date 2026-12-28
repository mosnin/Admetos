// Snapshot every direct grant and policy controlling this file. A change
// between directory lookup and the write rolls back all recipients.
export const fileState = `SELECT json_array(f.version_id,f.revision,f.name,f.folder_id,f.space_kind,f.space_ref,f.delivery_epoch,
 EXISTS(SELECT 1 FROM files_share_lock k WHERE k.target_id=f.id),
 (SELECT json_group_array(json_array(id,grantee_id,role,expires_at)) FROM
   (SELECT id,grantee_id,role,expires_at FROM share WHERE target_id=f.id AND (expires_at IS NULL OR expires_at>?) ORDER BY id LIMIT 513)),
 (SELECT json_group_array(json_array(user_id,library_role)) FROM
   (SELECT user_id,library_role FROM team_member WHERE org_id=f.org_id AND team_id=f.space_ref AND user_id IN(SELECT value FROM json_each(?)) ORDER BY user_id))
 ) state FROM file f WHERE f.id=? AND f.org_id=? AND f.trashed_at IS NULL AND f.scan='clean'`;
