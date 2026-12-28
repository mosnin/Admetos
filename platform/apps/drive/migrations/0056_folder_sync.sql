-- Device handles and local file metadata stay in the active Files tab.
-- Checkpoints reference only reconciled cloud versions. A deleted version
-- leaves a path marker to prevent silently restoring or republishing it.
CREATE TABLE files_sync_pair(
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL,user_id TEXT NOT NULL,root_id TEXT NOT NULL,
 label TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,last_run INTEGER,
 revision INTEGER NOT NULL DEFAULT 1,state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused','alert')),
 reason TEXT CHECK(reason IN ('unusual','missing','changes')), UNIQUE(org_id,user_id,root_id,label)
);
CREATE INDEX files_sync_user ON files_sync_pair(org_id,user_id,updated);
CREATE INDEX files_sync_root ON files_sync_pair(root_id);
CREATE INDEX files_sync_expire ON files_sync_pair(updated);
CREATE TABLE files_sync_point(
 pair TEXT NOT NULL,path_key TEXT NOT NULL,file_id TEXT,version TEXT,digest TEXT,updated INTEGER NOT NULL,
 PRIMARY KEY(pair,path_key)
);
CREATE INDEX files_sync_version ON files_sync_point(version);
CREATE INDEX files_sync_item ON files_sync_point(file_id);
CREATE TRIGGER files_sync_expire_version AFTER DELETE ON file_version BEGIN
 UPDATE files_sync_point SET version=NULL,digest=NULL,file_id=NULL WHERE version=OLD.id;
END;
CREATE TRIGGER files_sync_expire_item AFTER DELETE ON file BEGIN
 UPDATE files_sync_point SET version=NULL,digest=NULL,file_id=NULL WHERE file_id=OLD.id;
END;
CREATE TRIGGER files_sync_expire_pair AFTER DELETE ON files_sync_pair BEGIN
 DELETE FROM files_sync_point WHERE pair=OLD.id;
END;
CREATE TRIGGER files_sync_root_removed AFTER DELETE ON folder BEGIN
 DELETE FROM files_sync_pair WHERE root_id=OLD.id;
END;
CREATE TRIGGER files_sync_membership AFTER INSERT ON departed BEGIN
 DELETE FROM files_sync_pair WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER files_sync_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_sync_pair WHERE org_id=NEW.org_id;
END;
