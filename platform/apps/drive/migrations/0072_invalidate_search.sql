-- Clear the head of the index on publication even if the Worker
-- is interrupted before it has a chance to index the new version.
-- A stale locator can never remove another file's FTS document.
CREATE INDEX files_tail_org ON files_search_tail(org_id,file_id);

CREATE TRIGGER files_unindex_changed AFTER UPDATE OF version_id,scan,name ON file
 WHEN OLD.version_id<>NEW.version_id OR OLD.scan<>NEW.scan OR OLD.name<>NEW.name BEGIN
 DELETE FROM file_text WHERE rowid=COALESCE(
   (SELECT t.rowid FROM files_search_locator k CROSS JOIN file_text t
    WHERE k.file_id=OLD.id AND t.rowid=k.doc AND t.file_id=k.file_id),
   (SELECT t.rowid FROM file_text t WHERE t.file_id=OLD.id LIMIT 1)) AND file_id=OLD.id;
 DELETE FROM files_search_locator WHERE file_id=OLD.id;
 UPDATE file SET indexed_version=NULL,indexed_bytes=NULL,
  excerpt=CASE WHEN OLD.version_id=NEW.version_id AND NEW.scan='clean' THEN NEW.excerpt END,
  thumbnail=CASE WHEN OLD.version_id=NEW.version_id AND NEW.scan='clean' THEN NEW.thumbnail ELSE 0 END
  WHERE id=OLD.id;
END;
