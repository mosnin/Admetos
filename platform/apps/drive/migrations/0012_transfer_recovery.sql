-- Recovery is opt-in for new, signed-in Files transfers. Edit links, file
-- requests, programmatic clients and version uploads keep their own protocol.
ALTER TABLE upload ADD COLUMN web_resume INTEGER NOT NULL DEFAULT 0 CHECK(web_resume IN (0, 1));
CREATE INDEX upload_pending_person ON upload(org_id,by_id,created_at DESC)
  WHERE web_resume=1 AND status='open' AND by_type='user';
