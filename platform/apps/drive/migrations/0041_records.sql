-- Acknowledgements and signature consent are explicit decisions about one
-- revision. Viewing a document does not create a record.
CREATE TABLE files_record (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, file_id TEXT NOT NULL REFERENCES file(id) ON DELETE CASCADE,
 version_id TEXT NOT NULL, revision INTEGER NOT NULL, requester TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('read','signature')),
 name TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT, note TEXT NOT NULL,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','completed','declined','canceled','superseded','expired')),
 CHECK(kind='read' OR length(sha256)=64)
);
CREATE UNIQUE INDEX files_record_open ON files_record(file_id,kind) WHERE state='pending';
CREATE INDEX files_record_history ON files_record(org_id,file_id,created_at DESC,id DESC);
CREATE INDEX files_record_owner ON files_record(org_id,requester,updated_at DESC);
CREATE INDEX files_record_version ON files_record(version_id,kind,state);
CREATE INDEX files_record_expiry ON files_record(due_at) WHERE kind='read' OR state<>'completed';
CREATE TABLE files_recipient (
 record_id TEXT NOT NULL REFERENCES files_record(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
 challenge TEXT, expires INTEGER, decision TEXT CHECK(decision IN ('read','signature','decline')),
 decided_at INTEGER, signer TEXT, verified_email TEXT, statement TEXT, proof TEXT,
 PRIMARY KEY(record_id,user_id),
 CHECK(decision IS NULL OR (decided_at IS NOT NULL AND proof IS NOT NULL)),
 CHECK(decision IS NULL OR decision<>'signature' OR (verified_email IS NOT NULL AND signer IS NOT NULL))
);
CREATE INDEX files_recipient_user ON files_recipient(user_id,record_id);
CREATE TRIGGER record_superseded AFTER UPDATE OF version_id,trashed_at ON file
WHEN OLD.version_id<>NEW.version_id OR NEW.trashed_at IS NOT NULL
BEGIN
 UPDATE files_record SET state='superseded',updated_at=coalesce(NEW.trashed_at,NEW.updated_at)
  WHERE file_id=NEW.id AND state='pending';
END;
CREATE TRIGGER record_departure AFTER INSERT ON departed
BEGIN
 UPDATE files_record SET state='canceled',updated_at=NEW.at
  WHERE org_id=NEW.org_id AND state='pending' AND (requester=NEW.user_id OR id IN
    (SELECT record_id FROM files_recipient WHERE user_id=NEW.user_id AND decision IS NULL));
END;
CREATE TRIGGER record_answer AFTER UPDATE OF decision ON files_recipient
WHEN OLD.decision IS NULL AND NEW.decision IS NOT NULL
BEGIN
 UPDATE files_record SET state=CASE
   WHEN NEW.decision='decline' THEN 'declined'
   WHEN EXISTS(SELECT 1 FROM files_recipient WHERE record_id=NEW.record_id AND decision IS NULL) THEN 'pending'
   ELSE 'completed' END,
   updated_at=NEW.decided_at
   WHERE id=NEW.record_id AND state='pending';
 -- A completed signature fixes this version in history until the entire
 -- file is erased. It does not prevent edits creating *new* versions.
 UPDATE file_version SET retained_at=COALESCE(retained_at,NEW.decided_at),
  retained_by=COALESCE(retained_by,(SELECT requester FROM files_record WHERE id=NEW.record_id)),retain_until=NULL
  WHERE id=(SELECT version_id FROM files_record WHERE id=NEW.record_id AND state='completed' AND kind='signature');
END;
CREATE TRIGGER record_fixed BEFORE UPDATE ON files_record WHEN OLD.state<>'pending'
BEGIN SELECT RAISE(ABORT,'completed_record'); END;
CREATE TRIGGER record_answer_fixed BEFORE UPDATE ON files_recipient WHEN OLD.decision IS NOT NULL
BEGIN SELECT RAISE(ABORT,'completed_decision'); END;
CREATE TRIGGER record_members_fixed BEFORE INSERT ON files_recipient
WHEN NOT EXISTS(SELECT 1 FROM files_record WHERE id=NEW.record_id AND state='pending')
BEGIN SELECT RAISE(ABORT,'completed_record'); END;
CREATE TRIGGER record_delete_guard BEFORE DELETE ON files_record
WHEN OLD.kind='signature' AND OLD.state='completed' AND EXISTS(SELECT 1 FROM file WHERE id=OLD.file_id)
BEGIN SELECT RAISE(ABORT,'completed_record'); END;
CREATE TRIGGER record_signer_guard BEFORE DELETE ON files_recipient
WHEN EXISTS(SELECT 1 FROM files_record WHERE id=OLD.record_id AND kind='signature' AND state='completed')
BEGIN SELECT RAISE(ABORT,'completed_record'); END;
CREATE TRIGGER record_pin BEFORE UPDATE OF retained_at,retain_until ON file_version
WHEN (NEW.retained_at IS NULL OR NEW.retain_until IS NOT NULL) AND
 EXISTS(SELECT 1 FROM files_record WHERE version_id=OLD.id AND kind='signature' AND state='completed')
BEGIN SELECT RAISE(ABORT,'completed_record'); END;
