-- Optional proof of inbox control. Only pending, single-file viewer
-- invitations issued after both opt-ins can have a temporary visitor.
ALTER TABLE files_policy ADD COLUMN allow_visitor INTEGER NOT NULL DEFAULT 0 CHECK(allow_visitor IN (0,1));
ALTER TABLE file_invitation ADD COLUMN visitor_until INTEGER;
ALTER TABLE file_invitation ADD COLUMN visitor_at INTEGER;

-- No codes, credentials, public URLs, addresses or display metadata.
CREATE TABLE files_visitor (
  invitation TEXT PRIMARY KEY REFERENCES file_invitation(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  challenge TEXT,
  proof TEXT,
  issued INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  session TEXT,
  session_until INTEGER,
  expires INTEGER NOT NULL,
  CHECK((challenge IS NULL)=(proof IS NULL))
) WITHOUT ROWID;
CREATE INDEX visitor_expiry ON files_visitor(expires);
CREATE INDEX visitor_versions ON files_visitor(version_id);
CREATE INDEX visitor_grants ON file_invitation(org_id,visitor_until) WHERE visitor_until IS NOT NULL;

-- A changed invitation can never revive an old code or browser. Do not
-- restore visitor privileges on leaving spam or re-enabling a policy.
CREATE TRIGGER visitor_end AFTER UPDATE OF state,spam_at,role,expires_at,visitor_until,target_id,recipient_email ON file_invitation
WHEN OLD.visitor_until IS NOT NULL AND
  (NEW.state<>'pending' OR NEW.spam_at IS NOT NULL OR NEW.role<>'viewer'
   OR NEW.expires_at<>OLD.expires_at OR NEW.visitor_until IS NOT OLD.visitor_until
   OR NEW.target_id<>OLD.target_id OR NEW.recipient_email<>OLD.recipient_email)
BEGIN
 DELETE FROM files_visitor WHERE invitation=NEW.id;
 UPDATE file_invitation SET visitor_until=NULL WHERE id=NEW.id AND visitor_until IS NOT NULL;
END;
CREATE TRIGGER visitor_policy AFTER UPDATE OF allow_visitor,allow_external ON files_policy
WHEN NEW.allow_visitor=0 OR NEW.allow_external=0 BEGIN
 UPDATE file_invitation SET visitor_until=NULL WHERE org_id=NEW.org_id AND visitor_until IS NOT NULL;
END;
CREATE TRIGGER visitor_replaced AFTER UPDATE OF version_id,trashed_at,scan,folder_id,space_kind,space_ref ON file
WHEN OLD.version_id<>NEW.version_id OR NEW.trashed_at IS NOT NULL OR NEW.scan<>'clean'
 OR OLD.folder_id IS NOT NEW.folder_id OR OLD.space_kind<>NEW.space_kind OR OLD.space_ref<>NEW.space_ref BEGIN
 DELETE FROM files_visitor WHERE version_id=OLD.version_id;
END;
CREATE TRIGGER visitor_deleted AFTER DELETE ON file BEGIN
 DELETE FROM files_visitor WHERE version_id=OLD.version_id;
END;
