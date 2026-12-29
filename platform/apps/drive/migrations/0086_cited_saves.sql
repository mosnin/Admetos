-- Temporary saved-version checks for an explicit Save excerpts upload.
-- Contains opaque IDs, revision numbers and a session digest. No questions,
-- filenames or excerpts. Reclaim it on both publish and cancellation.
ALTER TABLE upload ADD COLUMN excerpt_refs TEXT;

CREATE TRIGGER files_end_excerpt AFTER UPDATE OF status ON upload
WHEN NEW.excerpt_refs IS NOT NULL AND NEW.status IN ('completed','aborted')
BEGIN
  UPDATE upload SET excerpt_refs=NULL WHERE id=NEW.id;
END;
