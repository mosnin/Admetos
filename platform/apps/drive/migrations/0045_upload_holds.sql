-- Used in the same D1 batch as INSERT upload. An exception from ANY guard
-- releases the other holds. Older Workers do not use this assertion view.
CREATE VIEW files_upload_hold AS SELECT
 org_id,bytes,0 AS included,NULL AS share_id,NULL AS link_role,created_at AS started
 FROM upload WHERE 0;
CREATE TRIGGER files_upload_hold_write INSTEAD OF INSERT ON files_upload_hold BEGIN
 UPDATE share SET used_files=used_files+1,used_bytes=used_bytes+CASE WHEN role='upload' THEN NEW.bytes ELSE 0 END
 WHERE id=NEW.share_id AND org_id=NEW.org_id AND grantee_kind='link' AND role=NEW.link_role
 AND expires_at>NEW.started AND used_files<max_files AND (role='editor' OR used_bytes+NEW.bytes<=max_bytes);
 SELECT RAISE(ABORT,'files_request_full') WHERE NEW.link_role='upload' AND changes()=0;
 SELECT RAISE(ABORT,'files_edit_full') WHERE NEW.link_role='editor' AND changes()=0;

 SELECT RAISE(ABORT,'files_org_closed') WHERE NOT EXISTS(
  SELECT 1 FROM org_usage WHERE org_id=NEW.org_id AND deleting=0);
 SELECT RAISE(ABORT,'files_org_full') WHERE EXISTS(
  SELECT 1 FROM org_usage WHERE org_id=NEW.org_id AND used_bytes+reserved_bytes+NEW.bytes>quota_bytes);
 SELECT RAISE(ABORT,'files_hold_unpaid') WHERE EXISTS(
  SELECT 1 FROM org_usage WHERE org_id=NEW.org_id AND writes_held=1 AND used_bytes+reserved_bytes+NEW.bytes>NEW.included);
 UPDATE org_usage SET reserved_bytes=reserved_bytes+NEW.bytes WHERE org_id=NEW.org_id;
END;
