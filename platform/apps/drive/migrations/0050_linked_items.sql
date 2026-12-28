-- Personal shortcuts hold an app record's identifier only. Names, URLs
-- and object cards are resolved by the authenticated reader at use time.
CREATE TABLE files_linked_item (
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,user_id TEXT NOT NULL,location TEXT NOT NULL,
 app_id TEXT NOT NULL,urn TEXT,installation TEXT,created_at INTEGER NOT NULL,
 UNIQUE(org_id,user_id,location,urn)
);
CREATE INDEX files_linked_location ON files_linked_item(org_id,user_id,location,id);
CREATE INDEX files_linked_member ON files_linked_item(org_id,user_id,id);
CREATE INDEX files_linked_app ON files_linked_item(org_id,app_id);
CREATE INDEX files_linked_parent ON files_linked_item(location);
CREATE TRIGGER files_linked_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_linked_item WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER files_linked_erasure AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_linked_item WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER files_linked_location_cleanup AFTER DELETE ON folder BEGIN
 DELETE FROM files_linked_item WHERE location=OLD.id;
END;
