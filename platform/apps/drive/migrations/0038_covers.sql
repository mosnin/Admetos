-- Preview work belongs to one immutable stored object. A file-level cursor
-- makes a bounded pass over earlier uploads possible without rescanning the
-- library or scheduling one converter for every duplicate.
ALTER TABLE preview ADD COLUMN cover_checked INTEGER NOT NULL DEFAULT 0 CHECK(cover_checked IN (0,1));
ALTER TABLE file ADD COLUMN cover_checked INTEGER NOT NULL DEFAULT 0 CHECK(cover_checked IN (0,1));
CREATE INDEX files_cover_waiting ON file(id)
  WHERE cover_checked=0 AND thumbnail=0 AND trashed_at IS NULL AND scan='clean'
    AND bytes BETWEEN 1 AND 20971520
    AND (media_type IN ('application/pdf','application/zip') OR media_type GLOB 'image/*' OR media_type GLOB 'video/*');
CREATE TRIGGER files_cover_change AFTER UPDATE OF version_id ON file
WHEN OLD.version_id<>NEW.version_id AND NEW.cover_checked<>0
BEGIN UPDATE file SET cover_checked=0 WHERE id=NEW.id; END;
