-- Post-publication failures must not make a committed upload appear to
-- have failed. Keep a short retry schedule on that version, and leave
-- room in the sweep for newer files if one cannot be indexed.
ALTER TABLE file ADD COLUMN index_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE file ADD COLUMN index_retry_at INTEGER NOT NULL DEFAULT 0;

CREATE TRIGGER files_index_retry_reset AFTER UPDATE OF version_id,scan,name ON file
 WHEN OLD.index_failures>0 AND
  (OLD.version_id<>NEW.version_id OR OLD.scan<>NEW.scan OR OLD.name<>NEW.name) BEGIN
 UPDATE file SET index_failures=0,index_retry_at=0 WHERE id=OLD.id;
END;
CREATE INDEX files_index_work ON file(updated_at,id)
 WHERE (indexed_version IS NULL OR indexed_version<>version_id)
 AND index_failures<3 AND scan='clean' AND trashed_at IS NULL;
