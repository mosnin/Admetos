-- Temporary working copies have their own namespace. They never enter the
-- file tree, search, shares, links, agents or a workspace admin's archive.
CREATE TABLE files_draft (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 source_id TEXT,
 metadata TEXT NOT NULL,
 revision INTEGER NOT NULL,
 bytes INTEGER NOT NULL CHECK(bytes>=0),
 object_key TEXT NOT NULL UNIQUE,
 updated_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL
);
CREATE INDEX files_draft_user ON files_draft(org_id,user_id,updated_at);
CREATE INDEX files_draft_expiry ON files_draft(expires_at);
CREATE INDEX files_draft_source ON files_draft(source_id);

-- Durable cleanup intent even if the Worker dies between object PUT and
-- publishing the revision. A stage never refers to an existing object.
CREATE TABLE files_draft_stage (
 object_key TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX files_draft_pending ON files_draft_stage(expires_at);
CREATE TRIGGER files_draft_staged AFTER DELETE ON files_draft_stage
 WHEN NOT EXISTS (SELECT 1 FROM files_draft WHERE object_key=OLD.object_key)
 BEGIN
  INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES('object',OLD.object_key,OLD.org_id);
 END;
CREATE TRIGGER files_draft_reserve AFTER INSERT ON files_draft BEGIN
 UPDATE org_usage SET reserved_bytes=reserved_bytes+NEW.bytes WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER files_draft_replace AFTER UPDATE OF object_key ON files_draft BEGIN
 UPDATE org_usage SET reserved_bytes=reserved_bytes+NEW.bytes-OLD.bytes WHERE org_id=NEW.org_id;
 INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES('object',OLD.object_key,OLD.org_id);
END;
CREATE TRIGGER files_draft_discard AFTER DELETE ON files_draft BEGIN
 UPDATE org_usage SET reserved_bytes=MAX(0,reserved_bytes-OLD.bytes) WHERE org_id=OLD.org_id;
 INSERT OR IGNORE INTO file_cleanup(kind,ref,org_id) VALUES('object',OLD.object_key,OLD.org_id);
END;
CREATE TRIGGER files_draft_leave AFTER INSERT ON departed BEGIN
 DELETE FROM files_draft WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER files_draft_forget AFTER DELETE ON file BEGIN
 DELETE FROM files_draft WHERE source_id=OLD.id;
END;
CREATE TRIGGER files_draft_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_draft WHERE org_id=NEW.org_id;
END;
