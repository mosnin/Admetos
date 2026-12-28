-- Optional receipt on a person's normal upload, never on an app upload.
-- No path, grantee, storage URL, auth token or content is copied here.
ALTER TABLE upload ADD COLUMN product_review TEXT;
ALTER TABLE upload ADD COLUMN product_request TEXT;
CREATE UNIQUE INDEX files_product_once ON upload (org_id,by_id,product_request)
 WHERE product_request IS NOT NULL AND status<>'aborted';

-- A single failed precondition aborts a publication or a whole sharing batch.
CREATE VIEW files_product_guard AS SELECT 1 AS valid WHERE 0;
CREATE TRIGGER files_product_check INSTEAD OF INSERT ON files_product_guard BEGIN
 SELECT RAISE(ABORT,'files_product_changed') WHERE NEW.valid IS NOT 1;
END;
