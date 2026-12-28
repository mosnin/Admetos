-- Temporary, regenerable previews, outside the user's file tree. Lease key
-- changes on retry so a late converter can never replace a newer result.
CREATE TABLE files_rendition (
 version_id TEXT NOT NULL,format TEXT NOT NULL,org_id TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE, bytes INTEGER NOT NULL DEFAULT 0,
 expires_at INTEGER NOT NULL,
 PRIMARY KEY(version_id,format)
);
CREATE INDEX files_rendition_expiry ON files_rendition(expires_at);
CREATE INDEX files_rendition_budget ON files_rendition(org_id);
CREATE TRIGGER files_rendition_remove AFTER DELETE ON files_rendition BEGIN
 INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES('object',OLD.object_key,OLD.org_id);
END;
CREATE TRIGGER files_rendition_prune AFTER DELETE ON file_version BEGIN
 DELETE FROM files_rendition WHERE version_id=OLD.id;
END;
CREATE TRIGGER files_rendition_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_rendition WHERE org_id=NEW.org_id;
END;
