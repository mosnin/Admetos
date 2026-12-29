-- Keep the already-computed upload digests once per clean multipart object.
-- 64 hex characters per 8 MiB part, up to 640 parts per object. Like the
-- full digest these belong to an authorized revision, never a resume token.
CREATE TABLE files_download_parts (
  org_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  digests TEXT NOT NULL CHECK (
    length(digests) BETWEEN 128 AND 40960
    AND length(digests) % 64 = 0
    AND digests NOT GLOB '*[^0-9a-f]*'
  ),
  PRIMARY KEY(org_id, object_key)
) WITHOUT ROWID;

CREATE TRIGGER files_download_release AFTER DELETE ON file_version
WHEN OLD.bytes > 8388608 AND NOT EXISTS (
  SELECT 1 FROM file_version WHERE object_key=OLD.object_key AND org_id=OLD.org_id
)
BEGIN
  DELETE FROM files_download_parts WHERE org_id=OLD.org_id AND object_key=OLD.object_key;
END;
