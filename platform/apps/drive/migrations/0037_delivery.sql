-- File managers set inherited feature restrictions. Workspace rules are
-- evaluated independently, on every request, including active links.
CREATE TABLE files_delivery (
 org_id TEXT NOT NULL,target TEXT PRIMARY KEY,scope TEXT NOT NULL CHECK(scope IN ('readers','nonManagers')),
 actions TEXT NOT NULL CHECK(json_valid(actions)),revision INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,updated_by TEXT NOT NULL
);
CREATE INDEX delivery_workspace ON files_delivery(org_id,target);
CREATE TABLE files_data_rule (
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,name TEXT NOT NULL,label TEXT,value TEXT,
 actions TEXT NOT NULL CHECK(json_valid(actions)),mode TEXT NOT NULL CHECK(mode IN ('observe','block')),
 created_by TEXT NOT NULL,created_at INTEGER NOT NULL
);
CREATE INDEX rule_workspace ON files_data_rule(org_id,label,value);
CREATE TABLE files_exception (
 rule TEXT NOT NULL REFERENCES files_data_rule(id) ON DELETE CASCADE,
 target TEXT NOT NULL,org_id TEXT NOT NULL,reason TEXT NOT NULL,
 by_user TEXT NOT NULL,created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 PRIMARY KEY(rule,target)
);
CREATE INDEX exception_workspace ON files_exception(org_id,expires_at);
CREATE TRIGGER rule_protect_label BEFORE DELETE ON files_label
 WHEN EXISTS(SELECT 1 FROM files_data_rule WHERE org_id=OLD.org_id AND label=OLD.id)
 AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=OLD.org_id AND deleting=1)
 BEGIN SELECT RAISE(ABORT,'label_rule'); END;
CREATE TRIGGER delivery_file_delete AFTER DELETE ON file BEGIN
 DELETE FROM files_delivery WHERE target=OLD.id;
 DELETE FROM files_exception WHERE target=OLD.id;
END;
CREATE TRIGGER delivery_folder_delete AFTER DELETE ON folder BEGIN
 DELETE FROM files_delivery WHERE target=OLD.id;
 DELETE FROM files_exception WHERE target=OLD.id;
END;
CREATE TRIGGER delivery_org_delete AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_exception WHERE org_id=NEW.org_id;
 DELETE FROM files_data_rule WHERE org_id=NEW.org_id;
 DELETE FROM files_delivery WHERE org_id=NEW.org_id;
END;
