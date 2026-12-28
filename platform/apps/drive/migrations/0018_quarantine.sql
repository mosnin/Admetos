-- An unchecked submission is still an upload. There is no readable file,
-- version, preview or index entry until a complete inspection succeeds.
ALTER TABLE upload ADD COLUMN scan_wait INTEGER NOT NULL DEFAULT 0 CHECK (scan_wait IN (0,1,2));
ALTER TABLE upload ADD COLUMN scan_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE upload ADD COLUMN requires_engine INTEGER NOT NULL DEFAULT 0;
ALTER TABLE file_version ADD COLUMN inspection TEXT NOT NULL DEFAULT 'basic';
CREATE INDEX held_uploads ON upload(org_id,completing_at) WHERE scan_wait=1 AND status='completing';
CREATE INDEX blocked_files ON file(org_id,updated_at) WHERE scan='blocked';
