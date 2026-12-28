-- A signed-in download is bound to one account and expires quickly. It
-- never creates a public bearer URL or a second copy of the underlying bytes.
CREATE TABLE files_archive_part (
 id TEXT NOT NULL,part INTEGER NOT NULL,org_id TEXT NOT NULL,actor TEXT NOT NULL,
 entries TEXT NOT NULL,expires_at INTEGER NOT NULL,PRIMARY KEY(id,part)
);
CREATE INDEX archive_expiry ON files_archive_part(expires_at);
CREATE INDEX archive_actor ON files_archive_part(org_id,actor);
CREATE TRIGGER clear_member_exports AFTER INSERT ON departed BEGIN
 DELETE FROM files_archive_part WHERE org_id=NEW.org_id AND actor=NEW.user_id;
END;
