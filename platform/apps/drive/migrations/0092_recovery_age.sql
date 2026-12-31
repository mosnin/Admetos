-- retry_at=0 means immediately eligible, so it cannot tell us how long
-- work waited for its first attempt. Keep age separate from the lease.
-- The migration starts the clock for legacy work of unknown age. Preserve
-- its generation, phase and retry time so existing receipts remain valid.
ALTER TABLE file_cleanup ADD COLUMN queued_at INTEGER NOT NULL DEFAULT 0 CHECK(queued_at >= 0);
ALTER TABLE files_multipart_cleanup ADD COLUMN queued_at INTEGER NOT NULL DEFAULT 0 CHECK(queued_at >= 0);
UPDATE file_cleanup SET queued_at=unixepoch()*1000;
UPDATE files_multipart_cleanup SET queued_at=unixepoch()*1000;

-- Stamp all producers, including D1 triggers and older Workers. A new
-- generation gets its own clock. An ignored duplicate retains both.
DROP TRIGGER files_cleanup_generation;
CREATE TRIGGER files_cleanup_generation AFTER INSERT ON file_cleanup BEGIN
  UPDATE file_cleanup SET generation=lower(hex(randomblob(16))),queued_at=unixepoch()*1000
    WHERE rowid=NEW.rowid;
END;
CREATE TRIGGER files_multipart_queued AFTER INSERT ON files_multipart_cleanup BEGIN
  UPDATE files_multipart_cleanup SET queued_at=unixepoch()*1000 WHERE ticket=NEW.ticket;
END;
