-- An R2 upload ID can exist before the D1 reservation. A starting row
-- belongs either to the ticket transaction or to cleanup, never to both.
-- No file contents, names or upload credentials are copied here.
CREATE TABLE files_multipart_cleanup (
  ticket TEXT PRIMARY KEY,
  object_key TEXT NOT NULL,
  handle TEXT NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('starting', 'release')),
  retry_at INTEGER NOT NULL CHECK(retry_at >= 0),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0)
);
CREATE INDEX files_multipart_due ON files_multipart_cleanup(retry_at);

-- Keep the upload row's original store_upload_id for compatibility. An
-- interrupted or pre-upgrade abort leaves enough evidence to finish once.
INSERT INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at)
  SELECT id,object_key,store_upload_id,'release',0 FROM upload
  WHERE status='aborted' AND store_upload_id IS NOT NULL;

CREATE TRIGGER files_multipart_aborted AFTER UPDATE OF status ON upload
WHEN NEW.status='aborted' AND OLD.status<>'aborted' AND NEW.store_upload_id IS NOT NULL BEGIN
  INSERT OR IGNORE INTO files_multipart_cleanup(ticket,object_key,handle,phase,retry_at)
    VALUES(NEW.id,NEW.object_key,NEW.store_upload_id,'release',0);
END;

-- An earlier compatible Worker can still acknowledge a successful abort.
CREATE TRIGGER files_multipart_released AFTER UPDATE OF store_upload_id ON upload
WHEN NEW.store_upload_id IS NULL AND OLD.store_upload_id IS NOT NULL AND NEW.status='aborted' BEGIN
  DELETE FROM files_multipart_cleanup WHERE ticket=NEW.id AND handle=OLD.store_upload_id;
END;
