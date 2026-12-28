-- Timed manual retention is separate from the 30-day undo guarantee.
ALTER TABLE file_version ADD COLUMN retain_reason TEXT;
ALTER TABLE file_version ADD COLUMN retain_until INTEGER;
ALTER TABLE file_version ADD COLUMN undo_until INTEGER;
CREATE INDEX retained_lifetime ON file_version(retain_until) WHERE retain_until IS NOT NULL;
CREATE INDEX version_undo_lifetime ON file_version(undo_until) WHERE undo_until IS NOT NULL;

-- Store the exact approved selection, not filenames or bytes. Each new
-- version and the corresponding undo record commit in one transaction.
CREATE TABLE files_rewind (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, actor TEXT NOT NULL,
 as_of INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 started_at INTEGER, applied_at INTEGER,
 items TEXT NOT NULL, undo_of TEXT UNIQUE
);
CREATE INDEX rewind_actor ON files_rewind(org_id,actor,created_at DESC);
CREATE INDEX rewind_expiry ON files_rewind(expires_at);
CREATE TABLE files_rewind_item (
 plan_id TEXT NOT NULL REFERENCES files_rewind(id) ON DELETE CASCADE,
 file_id TEXT NOT NULL, prior_id TEXT NOT NULL, new_id TEXT, revision INTEGER, skipped TEXT,
 PRIMARY KEY(plan_id,file_id)
);
CREATE INDEX files_bulk_history ON bulk_plan(org_id,actor,applied_at DESC);
CREATE TRIGGER clear_member_rewinds AFTER INSERT ON departed
BEGIN
 DELETE FROM files_rewind WHERE org_id=NEW.org_id AND actor=NEW.user_id;
END;
