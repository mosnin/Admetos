-- Offsets into the preview, scoped to the exact R2 object. No document
-- text or credentials. Drop this index with the last underlying preview.
CREATE TABLE files_text_map (
  object_key TEXT PRIMARY KEY,
  sections TEXT NOT NULL CHECK(json_valid(sections)),
  cells TEXT NOT NULL CHECK(json_valid(cells)),
  clipped INTEGER NOT NULL CHECK(clipped IN (0,1))
);
CREATE TRIGGER files_map_removed AFTER DELETE ON preview BEGIN
 DELETE FROM files_text_map WHERE object_key=OLD.object_key;
END;

-- Refresh old extractions gradually on the existing preview queue.
-- Jobs already in progress retain their lease and retry counter.
ALTER TABLE preview ADD COLUMN places_ready INTEGER NOT NULL DEFAULT 0;
CREATE INDEX files_map_old ON preview(created_at,object_key)
 WHERE places_ready=0 AND state='done' AND text_bytes IS NOT NULL AND media_type IN ('application/zip','application/pdf');
