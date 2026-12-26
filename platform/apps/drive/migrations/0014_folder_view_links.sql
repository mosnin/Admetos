-- A public view link to a folder ends with the folder, including a folder
-- trashed as part of a tree. Restoring it must never reopen that access.
-- Older upload-only requests and member grants retain their own lifecycles.
CREATE TRIGGER end_folder_view_links AFTER UPDATE OF trashed_at ON folder
WHEN OLD.trashed_at IS NULL AND NEW.trashed_at IS NOT NULL
BEGIN
  INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail)
  SELECT 'aud_' || lower(hex(randomblob(12))), NEW.trashed_at, org_id, 'system', 'files',
         'folder.unshared', target_id, json_object('share', id, 'reason', 'trashed')
  FROM share
  WHERE target_kind = 'folder' AND target_id = NEW.id AND grantee_kind = 'link'
    AND role = 'viewer' AND maker_role IS NOT NULL;

  DELETE FROM share
  WHERE target_kind = 'folder' AND target_id = NEW.id AND grantee_kind = 'link'
    AND role = 'viewer' AND maker_role IS NOT NULL;
END;
