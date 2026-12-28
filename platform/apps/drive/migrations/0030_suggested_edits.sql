-- Bounded comments about a particular revision. The full source stays in
-- R2. Deleting a revision also removes its notes and proposed text.
ALTER TABLE file_version ADD COLUMN change_note TEXT;
ALTER TABLE file_version ADD COLUMN note_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE file_version ADD COLUMN note_by TEXT;
CREATE TABLE files_suggestion (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 file_id TEXT NOT NULL REFERENCES file(id) ON DELETE CASCADE,
 version_id TEXT NOT NULL REFERENCES file_version(id) ON DELETE CASCADE,
 author TEXT NOT NULL,
 start_pos INTEGER NOT NULL CHECK(start_pos>=0),
 end_pos INTEGER NOT NULL CHECK(end_pos>=start_pos),
 replacement TEXT NOT NULL,
 comment TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','withdrawn','accepted','rejected','superseded')),
 decided_at INTEGER,
 decided_by TEXT,
 result_id TEXT
);
CREATE INDEX suggestion_file ON files_suggestion(file_id,version_id,state,created_at DESC);
CREATE INDEX suggestion_author ON files_suggestion(org_id,author,state);
ALTER TABLE upload ADD COLUMN proposal_id TEXT;
CREATE INDEX suggestion_upload ON upload(version_id,proposal_id) WHERE proposal_id IS NOT NULL;

-- A check in Web is insufficient. In the same transaction as inserting
-- the new revision, require the suggestion to still be open, close it and
-- preserve its source for comparison.
CREATE TRIGGER suggestion_saved AFTER INSERT ON file_version
WHEN EXISTS (SELECT 1 FROM upload WHERE version_id=NEW.id AND proposal_id IS NOT NULL)
BEGIN
 UPDATE files_suggestion SET state='accepted',decided_at=NEW.created_at,decided_by=NEW.created_by,result_id=NEW.id
   WHERE state='pending' AND file_id=NEW.file_id AND org_id=NEW.org_id
   AND EXISTS(SELECT 1 FROM upload u WHERE u.version_id=NEW.id AND u.file_id=NEW.file_id
     AND u.proposal_id=files_suggestion.id AND u.base_version_id=files_suggestion.version_id
     AND u.by_type='user' AND u.by_id=NEW.created_by AND u.status='completing');
 SELECT RAISE(ABORT,'stale_file_version') WHERE changes()<>1;
 UPDATE file_version SET retained_by=COALESCE(retained_by,NEW.created_by),retained_at=COALESCE(retained_at,NEW.created_at)
   WHERE id=(SELECT base_version_id FROM upload WHERE version_id=NEW.id AND proposal_id IS NOT NULL);
 UPDATE file_version SET change_note='Accepted a suggested edit',note_revision=1,note_by=NEW.created_by WHERE id=NEW.id;
END;
CREATE TRIGGER supersede_suggestions AFTER UPDATE OF version_id,trashed_at ON file
WHEN OLD.version_id<>NEW.version_id OR NEW.trashed_at IS NOT NULL
BEGIN
 UPDATE files_suggestion SET state='superseded',decided_at=COALESCE(NEW.trashed_at,NEW.updated_at)
   WHERE file_id=NEW.id AND state='pending';
END;
CREATE TRIGGER withdraw_suggestions AFTER INSERT ON departed
BEGIN
 UPDATE files_suggestion SET state='withdrawn',decided_at=NEW.at WHERE org_id=NEW.org_id AND author=NEW.user_id AND state='pending';
END;
