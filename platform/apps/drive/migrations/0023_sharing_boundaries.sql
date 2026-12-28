-- A limited directory entry is anchored in a team/workspace location,
-- with a separate physical root in its creator's private space. Therefore
-- parent ACLs, recursive download, public traversal, copying, retention
-- and trashing a parent can never operate on the contents by accident.
ALTER TABLE folder ADD COLUMN limited_id TEXT;
CREATE TABLE files_anchor (
 root TEXT PRIMARY KEY, org_id TEXT NOT NULL, location TEXT NOT NULL,
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX files_anchor_location ON files_anchor(org_id,location);
CREATE TABLE files_share_lock (
 target_id TEXT PRIMARY KEY,org_id TEXT NOT NULL,created_by TEXT NOT NULL,created_at INTEGER NOT NULL
);
CREATE TRIGGER limited_child AFTER INSERT ON folder
 WHEN NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder WHERE id=NEW.parent_id AND limited_id IS NOT NULL)
 BEGIN
 UPDATE folder SET limited_id=(SELECT limited_id FROM folder WHERE id=NEW.parent_id) WHERE id=NEW.id;
END;
CREATE TRIGGER limited_folders_move BEFORE UPDATE OF parent_id ON folder
 WHEN OLD.parent_id IS NOT NEW.parent_id AND
  (OLD.limited_id=OLD.id OR OLD.limited_id IS NOT (SELECT limited_id FROM folder WHERE id=NEW.parent_id))
 BEGIN SELECT RAISE(ABORT,'limited_boundary'); END;
CREATE TRIGGER limited_files_move BEFORE UPDATE OF folder_id ON file
 WHEN OLD.folder_id IS NOT NEW.folder_id AND
  (SELECT limited_id FROM folder WHERE id=OLD.folder_id) IS NOT (SELECT limited_id FROM folder WHERE id=NEW.folder_id)
 BEGIN SELECT RAISE(ABORT,'limited_boundary'); END;

CREATE VIEW files_limited AS
 SELECT id,limited_id FROM folder WHERE limited_id IS NOT NULL
 UNION ALL SELECT f.id,p.limited_id FROM file f JOIN folder p ON p.id=f.folder_id WHERE p.limited_id IS NOT NULL;
CREATE TRIGGER limited_sharing BEFORE INSERT ON share
 WHEN (NEW.grantee_kind NOT IN ('team','person') OR NEW.created_by_type<>'user')
   AND EXISTS (SELECT 1 FROM files_limited WHERE id=NEW.target_id)
 BEGIN SELECT RAISE(ABORT,'limited_audience'); END;
CREATE TRIGGER limited_guests BEFORE INSERT ON file_invitation
 WHEN EXISTS (SELECT 1 FROM files_limited WHERE id=NEW.target_id)
 BEGIN SELECT RAISE(ABORT,'limited_audience'); END;

CREATE TRIGGER files_boundary_folder_cleanup AFTER DELETE ON folder BEGIN
 DELETE FROM files_anchor WHERE root=OLD.id OR location=OLD.id;
 DELETE FROM files_share_lock WHERE target_id=OLD.id;
END;
CREATE TRIGGER files_boundary_file_cleanup AFTER DELETE ON file BEGIN
 DELETE FROM files_share_lock WHERE target_id=OLD.id;
END;
