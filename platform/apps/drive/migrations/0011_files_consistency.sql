-- A part being written to R2 is not a received part. A claim prevents a
-- simultaneous retry from replacing the bytes after completion has begun.
ALTER TABLE upload_part ADD COLUMN writing TEXT;
ALTER TABLE upload_part ADD COLUMN claimed_at INTEGER;
ALTER TABLE upload ADD COLUMN parts_revision INTEGER NOT NULL DEFAULT 0;

CREATE INDEX upload_abort_cleanup ON upload (id)
  WHERE status = 'aborted' AND store_upload_id IS NOT NULL;

-- Check the destination after a transfer or scan, at the start of the
-- transaction that will insert the file and version and book the bytes.
-- This assertion view holds no data and also catches a missing replacement.
CREATE VIEW file_upload_guard AS SELECT id FROM upload;
CREATE TRIGGER file_upload_destination INSTEAD OF INSERT ON file_upload_guard
BEGIN
  SELECT RAISE(ABORT, 'upload_target_unavailable') WHERE NOT EXISTS (
    SELECT 1 FROM upload u
    WHERE u.id = NEW.id AND u.status = 'completing'
      AND NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id = u.org_id AND deleting = 1)
      AND (
        (u.replace_file_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM file f WHERE f.id = u.replace_file_id AND f.org_id = u.org_id AND f.trashed_at IS NULL
        ))
        OR (u.replace_file_id IS NULL AND (
          u.folder_id IS NULL OR EXISTS (
            SELECT 1 FROM folder f WHERE f.id = u.folder_id AND f.org_id = u.org_id AND f.trashed_at IS NULL
          )
        ))
      )
  );
END;

-- An assertion inside the same transaction as byte accounting, reference
-- handoff and audit. The view stores no additional data. A restore followed
-- by a second trash gets a new revision and its own full retention period.
CREATE VIEW file_purge_guard AS SELECT id, revision, trashed_at FROM file;
CREATE TRIGGER file_purge_if_unchanged INSTEAD OF INSERT ON file_purge_guard
BEGIN
  SELECT RAISE(ABORT, 'file_changed_before_purge') WHERE NOT EXISTS (
    SELECT 1 FROM file WHERE id = NEW.id AND revision = NEW.revision AND trashed_at IS NEW.trashed_at
  );
END;
