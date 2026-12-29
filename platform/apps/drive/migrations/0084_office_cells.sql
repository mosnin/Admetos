-- Version 2 position maps retain the addresses of later worksheet cells.
-- Let the existing preview queue refresh only a bounded number of older
-- complete extractions per sweep. Never reset an active lease in migration.
CREATE INDEX files_map_office_upgrade ON preview(created_at,object_key)
 WHERE places_ready=1 AND state='done' AND text_bytes IS NOT NULL AND media_type='application/zip';
