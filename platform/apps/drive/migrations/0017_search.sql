-- Legacy objects are indexed incrementally by the existing sweep.
ALTER TABLE file ADD COLUMN indexed_version TEXT;
ALTER TABLE file ADD COLUMN indexed_bytes INTEGER;
CREATE INDEX file_index_pending ON file(updated_at,id) WHERE indexed_version IS NULL AND scan='clean' AND trashed_at IS NULL;
