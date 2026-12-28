-- Retaining a revision changes only its lifetime. Access stays with the file.
-- Explicit file deletion and tenant erasure remove the history as before.
ALTER TABLE file_version ADD COLUMN retained_at INTEGER;
ALTER TABLE file_version ADD COLUMN retained_by TEXT;
ALTER TABLE file_version ADD COLUMN retained_for TEXT;
CREATE INDEX version_retention ON file_version(file_id,retained_at,version DESC);
