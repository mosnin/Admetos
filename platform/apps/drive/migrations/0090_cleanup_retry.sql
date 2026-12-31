-- Existing pending work remains immediately eligible. A scheduler claims a
-- bounded batch by moving retry_at into the future before leaving D1. An
-- interrupted Worker therefore cannot orphan its in-flight external work.
ALTER TABLE file_cleanup ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0);
ALTER TABLE file_cleanup ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0 CHECK(retry_at >= 0);
CREATE INDEX files_cleanup_due ON file_cleanup(kind, retry_at);

-- A late single-part write can requeue a key while its previous delete is
-- being acknowledged. A receipt for the old entry cannot clear the new one.
-- Legacy rows have the empty generation until their first replacement.
ALTER TABLE file_cleanup ADD COLUMN generation TEXT NOT NULL DEFAULT '';
CREATE TRIGGER files_cleanup_generation AFTER INSERT ON file_cleanup BEGIN
  UPDATE file_cleanup SET generation=lower(hex(randomblob(16))) WHERE rowid=NEW.rowid;
END;
