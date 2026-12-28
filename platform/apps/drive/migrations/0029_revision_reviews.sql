-- Decisions always name a revision. Keep the decision log when a manager
-- releases an approval and later reclaims the old bytes. File erasure
-- removes the whole log, including reviewer comments.
CREATE TABLE files_approval (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  file_id TEXT NOT NULL REFERENCES file(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  requester TEXT NOT NULL,
  note TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','changes','canceled','superseded','expired','retired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX one_review ON files_approval(file_id) WHERE state='pending';
CREATE INDEX approval_history ON files_approval(file_id,created_at DESC,id DESC);
CREATE INDEX approval_version ON files_approval(version_id,state);
CREATE INDEX approvals_out ON files_approval(org_id,requester,updated_at DESC);
CREATE TABLE files_vote (
  request_id TEXT NOT NULL REFERENCES files_approval(id) ON DELETE CASCADE,
  reviewer TEXT NOT NULL,
  decision TEXT CHECK(decision IN ('approve','changes')),
  decided_at INTEGER,
  comment TEXT,
  PRIMARY KEY(request_id,reviewer)
);
CREATE INDEX approvals_in ON files_vote(reviewer,request_id);

CREATE TRIGGER approval_change AFTER UPDATE OF version_id,trashed_at ON file
WHEN OLD.version_id<>NEW.version_id OR NEW.trashed_at IS NOT NULL
BEGIN
  UPDATE files_approval SET state='superseded',updated_at=COALESCE(NEW.trashed_at,NEW.updated_at)
    WHERE file_id=NEW.id AND state='pending';
END;

CREATE TRIGGER decide_approval AFTER UPDATE OF decision ON files_vote
WHEN OLD.decision IS NULL AND NEW.decision IS NOT NULL
BEGIN
  UPDATE files_approval SET updated_at=NEW.decided_at,state=CASE
    WHEN NEW.decision='changes' THEN 'changes'
    WHEN EXISTS(SELECT 1 FROM files_vote WHERE request_id=NEW.request_id AND decision IS NULL) THEN 'pending'
    ELSE 'approved' END
    WHERE id=NEW.request_id AND state='pending';
END;

CREATE TABLE files_content_lock (
  file_id TEXT PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  version_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('freeze','checkout')),
  holder TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  CHECK((mode='checkout')=(expires_at IS NOT NULL))
);
CREATE INDEX checkout_member ON files_content_lock(org_id,holder,mode);

-- Last line of defense even for an upload opened before the lock or for
-- a writer coming through another integration. A restore cannot masquerade
-- as check-in. Only the holder's upload of this exact base can check in.
CREATE TRIGGER locked_version BEFORE INSERT ON file_version
WHEN EXISTS (
  SELECT 1 FROM files_content_lock l WHERE l.file_id=NEW.file_id AND (
    l.mode='freeze' OR (l.expires_at>NEW.created_at AND NOT (
      NEW.created_by_type='user' AND NEW.created_by=l.holder AND EXISTS (
        SELECT 1 FROM upload u WHERE u.file_id=l.file_id AND u.version_id=NEW.id
          AND u.base_version_id=l.version_id AND u.by_type='user' AND u.by_id=l.holder
          AND u.status='completing' AND u.guest_invite IS NULL
      )
    ))
  )
)
BEGIN
  SELECT RAISE(ABORT,'files_content_locked');
END;
CREATE TRIGGER locked_trash BEFORE UPDATE OF trashed_at ON file
WHEN NEW.trashed_at IS NOT NULL AND OLD.trashed_at IS NULL AND
  EXISTS(SELECT 1 FROM files_content_lock WHERE file_id=OLD.id AND (mode='freeze' OR expires_at>NEW.trashed_at))
BEGIN
  SELECT RAISE(ABORT,'files_content_locked');
END;
CREATE TRIGGER check_in AFTER UPDATE OF version_id ON file
WHEN OLD.version_id<>NEW.version_id
BEGIN
  DELETE FROM files_content_lock WHERE file_id=NEW.id AND mode='checkout';
END;
CREATE TRIGGER release_checkout AFTER INSERT ON departed
BEGIN
  DELETE FROM files_content_lock WHERE org_id=NEW.org_id AND holder=NEW.user_id AND mode='checkout';
  UPDATE files_approval SET state='canceled',updated_at=NEW.at
    WHERE org_id=NEW.org_id AND state='pending' AND (requester=NEW.user_id OR id IN
      (SELECT request_id FROM files_vote WHERE reviewer=NEW.user_id AND decision IS NULL));
END;
