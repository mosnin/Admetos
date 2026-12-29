-- A revoked connection stays revoked when membership, folders or export
-- preferences are restored later.
CREATE INDEX files_desktop_root ON files_desktop(root);
CREATE TRIGGER desktop_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER desktop_remove_session AFTER DELETE ON files_session_grant BEGIN
 DELETE FROM files_desktop WHERE org_id=OLD.org_id AND user_id=OLD.user_id AND session_key=OLD.session_key;
END;
CREATE TRIGGER desktop_restrict AFTER INSERT ON files_device_policy
WHEN NEW.exports<>'all' OR NEW.offline<>'all' BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER desktop_restrict_update AFTER UPDATE OF exports,offline ON files_device_policy
WHEN NEW.exports<>'all' OR NEW.offline<>'all' BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER desktop_end AFTER UPDATE OF enabled ON files_desktop_policy
WHEN NEW.enabled=0 BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER desktop_off AFTER INSERT ON files_desktop_policy
WHEN NEW.enabled=0 BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER desktop_trash AFTER UPDATE OF trashed_at,space_kind,space_ref,limited_id ON folder
WHEN NEW.trashed_at IS NOT NULL OR NEW.space_kind<>OLD.space_kind OR NEW.space_ref<>OLD.space_ref OR NEW.limited_id IS NOT NULL BEGIN
 DELETE FROM files_desktop WHERE root=NEW.id;
END;
CREATE TRIGGER desktop_delete AFTER DELETE ON folder BEGIN
 DELETE FROM files_desktop WHERE root=OLD.id;
END;
CREATE TRIGGER desktop_org AFTER UPDATE OF deleting ON org_usage
WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_desktop WHERE org_id=NEW.org_id;
 DELETE FROM files_desktop_policy WHERE org_id=NEW.org_id;
END;
