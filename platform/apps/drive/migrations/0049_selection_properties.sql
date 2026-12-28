-- Values are private to one product, installation and exact consent.
-- A new selection of the same file starts empty. No FTS/index trigger.
ALTER TABLE files_app_grant ADD COLUMN properties TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(properties) AND length(CAST(properties AS BLOB))<=4096);
ALTER TABLE files_app_grant ADD COLUMN property_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files_app_grant ADD COLUMN property_version TEXT;
CREATE TRIGGER files_properties_changed AFTER UPDATE OF property_revision ON files_app_grant
 WHEN NEW.revoked_at IS NULL AND NEW.property_revision>OLD.property_revision BEGIN
 INSERT INTO files_app_event(grant_id,org_id,app_id,kind) VALUES(NEW.id,NEW.org_id,NEW.app_id,'changed');
END;
CREATE TRIGGER files_properties_removed AFTER UPDATE OF revoked_at ON files_app_grant
 WHEN OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL BEGIN
 UPDATE files_app_grant SET properties='[]',property_version=NULL,property_revision=0 WHERE id=NEW.id;
END;
