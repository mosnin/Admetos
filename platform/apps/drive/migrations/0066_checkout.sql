-- Record the specific check-out, including for a legacy editor that could
-- only supply the base version. A release followed by another check-out of
-- the same version by the same editor is a different editing session.
ALTER TABLE upload ADD COLUMN checkout_token TEXT;

CREATE TRIGGER reserve_checkout BEFORE INSERT ON upload
WHEN NEW.checkout_token IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM files_content_lock l
   WHERE l.file_id=NEW.replace_file_id AND l.org_id=NEW.org_id
     AND l.token=NEW.checkout_token AND l.mode='checkout'
     AND l.version_id=NEW.base_version_id AND l.expires_at>NEW.created_at
     AND l.holder=NEW.by_id AND NEW.by_type='user' AND NEW.guest_invite IS NULL
)
BEGIN
  SELECT RAISE(ABORT,'files_content_locked');
END;

DROP TRIGGER locked_version;
CREATE TRIGGER locked_version BEFORE INSERT ON file_version
WHEN EXISTS (
  SELECT 1 FROM files_content_lock l WHERE l.file_id=NEW.file_id AND (
    l.mode='freeze' OR (l.expires_at>NEW.created_at AND NOT (
      NEW.created_by_type='user' AND NEW.created_by=l.holder AND EXISTS (
        SELECT 1 FROM upload u WHERE u.file_id=l.file_id AND u.version_id=NEW.id
          AND u.base_version_id=l.version_id AND u.by_type='user' AND u.by_id=l.holder
          AND u.status='completing' AND u.guest_invite IS NULL AND u.checkout_token=l.token
      )
    ))
  )
) OR EXISTS (
  -- Use the partial upload_edit_version index for every version insertion.
  SELECT 1 FROM upload u WHERE u.version_id=NEW.id AND u.base_version_id IS NOT NULL
    AND u.checkout_token IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM files_content_lock l WHERE l.file_id=NEW.file_id
        AND l.token=u.checkout_token AND l.expires_at>NEW.created_at
        AND l.mode='checkout' AND l.version_id=u.base_version_id
    )
)
BEGIN
  SELECT RAISE(ABORT,'files_content_locked');
END;
