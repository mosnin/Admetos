-- Individually reviewed, renewable fixed-term holds. Nothing activates
-- preservation by default. The deployment must opt in a managed workspace.
CREATE TABLE files_hold (
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,reference TEXT NOT NULL,owner TEXT NOT NULL,
 created INTEGER NOT NULL,until_ts INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 1,
 requested_by TEXT,requested_at INTEGER,
 closed_at INTEGER,closed_by TEXT,files INTEGER NOT NULL
);
CREATE INDEX hold_org ON files_hold(org_id,closed_at,created);
CREATE UNIQUE INDEX hold_ref ON files_hold(org_id,reference COLLATE NOCASE) WHERE closed_at IS NULL;
CREATE INDEX hold_expiry ON files_hold(until_ts) WHERE closed_at IS NULL;
CREATE TABLE files_hold_item (
 hold_id TEXT NOT NULL,org_id TEXT NOT NULL,file_id TEXT NOT NULL,name TEXT NOT NULL,
 initial_version TEXT NOT NULL,added INTEGER NOT NULL,
 PRIMARY KEY(hold_id,file_id)
);
CREATE INDEX held_item ON files_hold_item(file_id,hold_id);
CREATE TABLE files_hold_grant (
 hold_id TEXT NOT NULL,user_id TEXT NOT NULL,org_id TEXT NOT NULL,by_id TEXT NOT NULL,
 can_review INTEGER NOT NULL,can_export INTEGER NOT NULL,can_audit INTEGER NOT NULL,until_ts INTEGER NOT NULL,
 PRIMARY KEY(hold_id,user_id), CHECK(by_id<>user_id AND can_review>=can_export)
);
CREATE INDEX hold_grantee ON files_hold_grant(org_id,user_id);
CREATE INDEX hold_grantor ON files_hold_grant(org_id,by_id);
CREATE TABLE files_hold_export (
 id TEXT PRIMARY KEY,hold_id TEXT NOT NULL,org_id TEXT NOT NULL,user_id TEXT NOT NULL,session_key TEXT NOT NULL,
 versions TEXT NOT NULL CHECK(json_valid(versions)),created INTEGER NOT NULL,expires INTEGER NOT NULL
);
CREATE INDEX hold_ticket ON files_hold_export(hold_id,user_id);
CREATE INDEX hold_ticket_expiry ON files_hold_export(expires);
CREATE TABLE files_hold_prune(file_id TEXT PRIMARY KEY);

-- A workspace closure still purges the live library. A held original has
-- one remaining reference per active case. No user-facing endpoint reads
-- this table. Release removes the last reference through normal R2 cleanup.
CREATE TABLE files_hold_archive(
 hold_id TEXT NOT NULL,org_id TEXT NOT NULL,file_id TEXT NOT NULL,version_id TEXT NOT NULL,
 object_key TEXT NOT NULL,bytes INTEGER NOT NULL,sha256 TEXT NOT NULL,media_type TEXT NOT NULL,
 created_at INTEGER NOT NULL,author_type TEXT NOT NULL,author TEXT NOT NULL,version INTEGER NOT NULL,
 name TEXT NOT NULL,PRIMARY KEY(hold_id,version_id)
);
CREATE INDEX hold_object ON files_hold_archive(object_key);
CREATE TRIGGER preserve_entry BEFORE INSERT ON files_hold_item BEGIN
 SELECT RAISE(ABORT,'files_hold_changed') WHERE NOT EXISTS(
  SELECT 1 FROM file f JOIN files_hold h ON h.id=NEW.hold_id AND h.org_id=f.org_id AND h.closed_at IS NULL
  JOIN org_usage u ON u.org_id=f.org_id AND u.deleting=0
  WHERE f.id=NEW.file_id AND f.org_id=NEW.org_id AND f.version_id=NEW.initial_version AND f.name=NEW.name
    AND f.scan='clean' AND f.space_kind IN ('workspace','team')
    AND NOT EXISTS(SELECT 1 FROM files_limited l WHERE l.id=f.id)
    AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)
 );
END;
CREATE TRIGGER preserve_delete BEFORE DELETE ON file
 WHEN EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=OLD.id)
  AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=OLD.org_id AND deleting=1)
 BEGIN SELECT RAISE(ABORT,'files_preserved'); END;
CREATE TRIGGER preserve_queue BEFORE INSERT ON file_deletion
 WHEN EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=NEW.target_id)
 BEGIN SELECT RAISE(ABORT,'files_preserved'); END;
CREATE TRIGGER preserve_version BEFORE DELETE ON file_version
 WHEN EXISTS(SELECT 1 FROM files_hold_item WHERE file_id=OLD.file_id)
 BEGIN
  SELECT RAISE(ABORT,'files_preserved') WHERE NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=OLD.org_id AND deleting=1);
  INSERT INTO files_hold_archive(hold_id,org_id,file_id,version_id,object_key,bytes,sha256,media_type,created_at,author_type,author,version,name)
  SELECT i.hold_id,OLD.org_id,OLD.file_id,OLD.id,OLD.object_key,OLD.bytes,OLD.sha256,OLD.media_type,OLD.created_at,
    OLD.created_by_type,OLD.created_by,OLD.version,i.name FROM files_hold_item i WHERE i.file_id=OLD.file_id;
 END;
CREATE TRIGGER release_archived_original AFTER DELETE ON files_hold_archive
 WHEN NOT EXISTS(SELECT 1 FROM files_hold_archive WHERE object_key=OLD.object_key)
  AND NOT EXISTS(SELECT 1 FROM file_version WHERE object_key=OLD.object_key)
 BEGIN INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES('object',OLD.object_key,OLD.org_id); END;
CREATE TRIGGER release_hold AFTER UPDATE OF closed_at ON files_hold WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL BEGIN
 INSERT OR IGNORE INTO files_hold_prune(file_id) SELECT file_id FROM files_hold_item WHERE hold_id=OLD.id;
 DELETE FROM files_hold_grant WHERE hold_id=OLD.id;
 DELETE FROM files_hold_item WHERE hold_id=OLD.id;
END;
CREATE TRIGGER release_grant AFTER DELETE ON files_hold_grant BEGIN
 DELETE FROM files_hold_export WHERE hold_id=OLD.hold_id AND user_id=OLD.user_id;
END;
CREATE TRIGGER preservation_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_hold_grant WHERE org_id=NEW.org_id AND (user_id=NEW.user_id OR by_id=NEW.user_id);
 UPDATE files_hold SET requested_by=NULL,requested_at=NULL,revision=revision+1 WHERE org_id=NEW.org_id AND requested_by=NEW.user_id AND closed_at IS NULL;
END;
CREATE TRIGGER preservation_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_hold_grant WHERE org_id=NEW.org_id;
END;
