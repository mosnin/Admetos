-- Controls recognized age envelopes. An unset policy follows the
-- workspace kind. This is not a classifier for all opaque formats.
ALTER TABLE files_device_policy ADD COLUMN encrypted INTEGER CHECK(encrypted IN (0,1));
CREATE VIEW files_accept_encrypted AS
 SELECT u.org_id FROM org_usage u LEFT JOIN files_device_policy p ON p.org_id=u.org_id
 WHERE coalesce(p.encrypted,u.personal)=1 AND u.deleting=0;
-- Recheck in the same transaction as the reservation and final version.
CREATE TRIGGER files_encrypted_upload BEFORE UPDATE OF status ON upload
 WHEN NEW.status='completed' AND EXISTS(SELECT 1 FROM file_version WHERE id=NEW.version_id AND media_type='application/x-age')
 AND NOT EXISTS(SELECT 1 FROM files_accept_encrypted WHERE org_id=NEW.org_id)
 BEGIN SELECT RAISE(ABORT,'files_encrypted_disabled'); END;
