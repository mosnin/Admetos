-- A quarantined invitation stays pending, so no existing guest code can
-- deliver it. Keep an earlier account binding to protect historical notes.
ALTER TABLE file_invitation ADD COLUMN spam_by TEXT;
ALTER TABLE file_invitation ADD COLUMN spam_at INTEGER;
CREATE INDEX files_spam_page ON file_invitation(spam_by, spam_at DESC, id DESC)
  WHERE state='pending' AND spam_at IS NOT NULL;
CREATE INDEX files_spam_expired ON file_invitation(min(expires_at, spam_at+2592000000))
  WHERE state='pending' AND spam_at IS NOT NULL;

-- Revocation, policy updates, departures and blocks all retire spam.
CREATE TRIGGER files_end_spam AFTER UPDATE OF state ON file_invitation
WHEN NEW.state<>'pending' AND NEW.spam_by IS NOT NULL
BEGIN
  UPDATE file_invitation SET spam_by=NULL, spam_at=NULL WHERE id=NEW.id;
END;
