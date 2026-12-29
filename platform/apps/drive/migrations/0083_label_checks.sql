-- Personal and opt-in. Queue only the uploader's own completed uploads.
-- No text, file name, score or inferred category is written here.
CREATE TABLE files_label_watch (
  org_id TEXT NOT NULL, user_id TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
  label_id TEXT NOT NULL REFERENCES files_label(id) ON DELETE CASCADE,
  suggested TEXT NOT NULL, enabled_at INTEGER NOT NULL,
  correct INTEGER NOT NULL DEFAULT 0,
  incorrect INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id,user_id)
);
CREATE INDEX files_label_watch_label ON files_label_watch(label_id);
CREATE TABLE files_label_check (
  watch_id TEXT NOT NULL REFERENCES files_label_watch(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES file(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES file_version(id) ON DELETE CASCADE,
  received INTEGER NOT NULL, review INTEGER NOT NULL DEFAULT 0 CHECK (review IN (0,1)),
  PRIMARY KEY (watch_id,version_id)
);
CREATE INDEX files_label_check_queue ON files_label_check(watch_id,review,received,version_id);
CREATE INDEX files_label_check_file ON files_label_check(file_id);
CREATE INDEX files_label_check_version ON files_label_check(version_id);
CREATE INDEX files_label_check_age ON files_label_check(received);
CREATE TRIGGER files_check_upload AFTER UPDATE OF status ON upload
WHEN NEW.status='completed' AND OLD.status<>'completed' AND NEW.by_type='user'
 AND NEW.space_kind<>'app' AND NEW.guest_invite IS NULL AND NEW.app_grant IS NULL
BEGIN
 INSERT INTO files_label_check(watch_id,file_id,version_id,received)
 SELECT w.id,NEW.file_id,NEW.version_id,v.created_at
 FROM files_label_watch w JOIN file_version v ON v.id=NEW.version_id AND v.org_id=w.org_id
 JOIN file f ON f.id=v.file_id AND f.org_id=w.org_id AND f.version_id=v.id
 WHERE w.org_id=NEW.org_id AND w.user_id=NEW.by_id AND v.scan='clean'
   AND f.trashed_at IS NULL AND f.scan='clean' AND v.created_by_type='user' AND v.created_by=w.user_id;
END;
CREATE TRIGGER files_check_replaced AFTER UPDATE OF version_id,trashed_at,scan ON file
WHEN NEW.version_id<>OLD.version_id OR NEW.trashed_at IS NOT NULL OR NEW.scan<>'clean'
BEGIN
 DELETE FROM files_label_check WHERE file_id=NEW.id;
END;
CREATE TRIGGER files_check_departure AFTER INSERT ON departed
BEGIN
 DELETE FROM files_label_watch WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
