-- The initiating browser can repeat a lost response for one ordinary upload.
-- The digest is scoped to the origin account and uploader. It grants no read
-- or write access. Existing tickets, request links and imports are unchanged.
ALTER TABLE upload ADD COLUMN start_key TEXT;
CREATE UNIQUE INDEX files_upload_start ON upload(start_key) WHERE start_key IS NOT NULL;
