-- Only batch and snapshot digests. Never store local filenames, path lists
-- or recipient details in the guard. Existing API clients remain unchanged.
ALTER TABLE folder ADD COLUMN drop_batch TEXT;
ALTER TABLE upload ADD COLUMN drop_review TEXT;
CREATE VIEW files_upload_guard AS SELECT 1 AS valid WHERE 0;
CREATE TRIGGER verify_upload_target INSTEAD OF INSERT ON files_upload_guard BEGIN
  SELECT RAISE(ABORT,'upload_target_unavailable') WHERE NEW.valid IS NOT 1;
END;
