-- Access to a selected original is separate from the app's attachment
-- space. The installation directory is checked again on every read/write.
CREATE TABLE files_app_grant (
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,app_id TEXT NOT NULL,app_name TEXT NOT NULL,origin TEXT NOT NULL,
 installation TEXT NOT NULL,owner TEXT NOT NULL,file_id TEXT NOT NULL,
 version_id TEXT,action TEXT NOT NULL CHECK(action IN ('read','edit')),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,revoked_at INTEGER,
 CHECK(action<>'edit' OR version_id IS NULL)
);
CREATE INDEX app_grants_by_user ON files_app_grant(org_id,owner,revoked_at,expires_at);
CREATE INDEX app_grants_by_file ON files_app_grant(file_id,revoked_at,expires_at);
CREATE INDEX app_grants_by_app ON files_app_grant(org_id,app_id,revoked_at,expires_at);
CREATE TABLE files_app_event (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, grant_id TEXT NOT NULL,
 org_id TEXT NOT NULL,app_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('selected','changed','removed'))
);
CREATE INDEX app_events ON files_app_event(org_id,app_id,seq);
ALTER TABLE upload ADD COLUMN app_grant TEXT;

CREATE TRIGGER app_selected AFTER INSERT ON files_app_grant BEGIN
 INSERT INTO files_app_event(grant_id,org_id,app_id,kind) VALUES(NEW.id,NEW.org_id,NEW.app_id,'selected');
END;
CREATE TRIGGER app_removed AFTER UPDATE OF revoked_at ON files_app_grant WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL BEGIN
 INSERT INTO files_app_event(grant_id,org_id,app_id,kind) VALUES(NEW.id,NEW.org_id,NEW.app_id,'removed');
END;
CREATE TRIGGER app_changed AFTER UPDATE OF version_id,name,scan,trashed_at ON file
 WHEN OLD.version_id IS NOT NEW.version_id OR OLD.name IS NOT NEW.name OR OLD.scan IS NOT NEW.scan OR OLD.trashed_at IS NOT NEW.trashed_at
 BEGIN
 INSERT INTO files_app_event(grant_id,org_id,app_id,kind)
 SELECT id,org_id,app_id,CASE WHEN NEW.trashed_at IS NOT NULL OR NEW.scan<>'clean' THEN 'removed' ELSE 'changed' END
 FROM files_app_grant WHERE file_id=NEW.id AND revoked_at IS NULL AND (
  version_id IS NULL OR OLD.name IS NOT NEW.name OR OLD.scan IS NOT NEW.scan OR OLD.trashed_at IS NOT NEW.trashed_at);
END;
CREATE TRIGGER app_deleted AFTER DELETE ON file BEGIN
 UPDATE files_app_grant SET revoked_at=coalesce(OLD.trashed_at,OLD.updated_at) WHERE file_id=OLD.id AND revoked_at IS NULL;
END;
CREATE TRIGGER app_publication_guard BEFORE UPDATE OF status ON upload
 WHEN NEW.status='completed' AND NEW.app_grant IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'upload_target_unavailable') WHERE NOT EXISTS(
   SELECT 1 FROM files_app_grant g JOIN file f ON f.id=g.file_id AND f.org_id=g.org_id
   WHERE g.id=NEW.app_grant AND g.file_id=NEW.replace_file_id AND g.org_id=NEW.org_id
   AND NEW.by_type='app' AND NEW.by_id=g.app_id AND g.action='edit' AND g.revoked_at IS NULL
   AND g.expires_at>(SELECT created_at FROM file_version WHERE id=NEW.version_id)
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=g.org_id AND user_id=g.owner)
 );
END;
