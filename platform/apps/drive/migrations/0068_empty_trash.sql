-- Only signed-in people can empty a space. A short-lived review keeps
-- identifiers, never names or content. Confirmation transfers the exact
-- set to file_deletion, then only aggregate progress remains.
CREATE TABLE files_trash_job (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
 space TEXT NOT NULL, session_key TEXT, created INTEGER NOT NULL,
 expires INTEGER NOT NULL, confirmed INTEGER, lease_until INTEGER,
 roots INTEGER NOT NULL DEFAULT 0, files INTEGER NOT NULL DEFAULT 0,
 folders INTEGER NOT NULL DEFAULT 0, versions INTEGER NOT NULL DEFAULT 0,
 bytes INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX trash_expiry ON files_trash_job(expires);
CREATE INDEX trash_person ON files_trash_job(org_id,user_id,space,confirmed);
CREATE TABLE files_trash_pick (
 job TEXT NOT NULL REFERENCES files_trash_job(id) ON DELETE CASCADE,
 target TEXT NOT NULL, is_file INTEGER NOT NULL, is_root INTEGER NOT NULL,
 PRIMARY KEY(job,target)
) WITHOUT ROWID;
CREATE INDEX trash_reviewed ON files_trash_pick(target);

-- Invalidate on restore and re-trash even within the same millisecond, or
-- on any change to the placement, body or visible revision. A stale count
-- aborts the whole submission, never a partial deletion. A new root created
-- in Trash independently has no effect.
CREATE TRIGGER trash_file_changed AFTER UPDATE OF trashed_at,trashed_via,version_id,name,folder_id,space_kind,space_ref,org_id,scan ON file
WHEN OLD.trashed_at IS NOT NULL BEGIN
 DELETE FROM files_trash_pick WHERE target=OLD.id;
END;
CREATE TRIGGER trash_folder_changed AFTER UPDATE OF trashed_at,trashed_via,name,parent_id,space_kind,space_ref,org_id ON folder
WHEN OLD.trashed_at IS NOT NULL BEGIN
 DELETE FROM files_trash_pick WHERE target=OLD.id;
END;
CREATE TRIGGER trash_file_removed AFTER DELETE ON file WHEN OLD.trashed_at IS NOT NULL BEGIN
 DELETE FROM files_trash_pick WHERE target=OLD.id;
END;
CREATE TRIGGER trash_folder_removed AFTER DELETE ON folder WHEN OLD.trashed_at IS NOT NULL BEGIN
 DELETE FROM files_trash_pick WHERE target=OLD.id;
END;
CREATE TRIGGER trash_revision_removed AFTER DELETE ON file_version BEGIN
 DELETE FROM files_trash_pick WHERE target=OLD.file_id;
END;
CREATE TRIGGER trash_revision_added AFTER INSERT ON file_version BEGIN
 DELETE FROM files_trash_pick WHERE target=NEW.file_id;
END;
CREATE TRIGGER trash_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_trash_job WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER trash_shutdown AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_trash_job WHERE org_id=NEW.org_id;
END;
CREATE VIEW files_trash_guard AS SELECT 1 AS valid WHERE 0;
CREATE TRIGGER trash_review_current INSTEAD OF INSERT ON files_trash_guard BEGIN
 SELECT RAISE(ABORT,'trash_review_changed') WHERE NEW.valid IS NOT 1;
END;
