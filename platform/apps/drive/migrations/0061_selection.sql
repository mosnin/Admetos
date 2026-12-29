-- Each short-lived selection is private to the person, workspace and session.
-- Pages contain references and comparison values only. A page never grants
-- access and is never used directly as the input to a destructive operation.
CREATE TABLE files_selection (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 session_key TEXT NOT NULL,
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 trash INTEGER NOT NULL,
 total INTEGER NOT NULL DEFAULT 0,
 pages INTEGER NOT NULL DEFAULT 0,
 files INTEGER NOT NULL DEFAULT 0,
 bytes INTEGER NOT NULL DEFAULT 0,
 confirmed INTEGER,
 exclusions TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX selection_expiry ON files_selection(expires);
CREATE INDEX selection_owner ON files_selection(org_id,user_id,created DESC);
CREATE TABLE files_selection_page (
 selection_id TEXT NOT NULL REFERENCES files_selection(id) ON DELETE CASCADE,
 page INTEGER NOT NULL,
 entries TEXT NOT NULL,
 n INTEGER NOT NULL,
 files INTEGER NOT NULL,
 bytes INTEGER NOT NULL,
 PRIMARY KEY(selection_id,page)
) WITHOUT ROWID;
CREATE TRIGGER selection_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_selection WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER selection_shutdown AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_selection WHERE org_id=NEW.org_id;
END;
