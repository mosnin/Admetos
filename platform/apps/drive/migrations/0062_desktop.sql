-- A revocable, read-only folder connection is tied to the originating
-- session. Only Web can open that session reference. Neither a desktop
-- password nor an Admetos password is stored here.
CREATE TABLE files_desktop (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
 root TEXT NOT NULL, space_kind TEXT NOT NULL, space_ref TEXT NOT NULL,
 label TEXT NOT NULL, session_key TEXT NOT NULL, sealed_ticket TEXT NOT NULL,
 secret_digest TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
 checked INTEGER, state TEXT CHECK(state IN ('active','denied','missing','large','unavailable'))
);
CREATE INDEX files_desktop_user ON files_desktop(org_id,user_id,expires);
CREATE INDEX files_desktop_session ON files_desktop(org_id,user_id,session_key);
CREATE INDEX files_desktop_expiry ON files_desktop(expires);
CREATE TABLE files_desktop_policy (
 org_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL
);
