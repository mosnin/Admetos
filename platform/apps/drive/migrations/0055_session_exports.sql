-- Session approval applies to a workspace, a person and a signed-in browser
-- session. Files receives a scoped digest, never a session id or cookie.
CREATE TABLE files_device_policy(
 org_id TEXT PRIMARY KEY,
 exports TEXT NOT NULL CHECK(exports IN ('all','approved','none')),
 offline TEXT NOT NULL CHECK(offline IN ('all','approved','none')),
 transfers INTEGER NOT NULL CHECK(transfers IN (0,1)),
 revision INTEGER NOT NULL
);
CREATE TABLE files_session_grant(
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,user_id TEXT NOT NULL,session_key TEXT NOT NULL,
 label TEXT NOT NULL,proposed INTEGER NOT NULL,expires INTEGER NOT NULL,granted INTEGER NOT NULL DEFAULT 0,
 manager TEXT,UNIQUE(org_id,user_id,session_key)
);
CREATE INDEX session_expire ON files_session_grant(expires);
CREATE INDEX session_directory ON files_session_grant(org_id,granted,proposed);
CREATE TRIGGER invalidate_session_consents AFTER UPDATE ON files_device_policy BEGIN
 DELETE FROM files_session_grant WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER device_departed AFTER INSERT ON departed BEGIN
 DELETE FROM files_session_grant WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER close_device_policy AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_session_grant WHERE org_id=NEW.org_id;
 DELETE FROM files_device_policy WHERE org_id=NEW.org_id;
END;
