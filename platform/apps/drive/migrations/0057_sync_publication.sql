-- Bind a reviewed sync upload to the current pair generation. Its private
-- proof is no longer needed after publication or release.
ALTER TABLE upload ADD COLUMN sync_review TEXT;
CREATE TRIGGER release_sync_proof AFTER UPDATE OF status ON upload
 WHEN NEW.sync_review IS NOT NULL AND NEW.status IN ('completed','aborted') BEGIN
 UPDATE upload SET sync_review=NULL WHERE id=NEW.id;
END;
