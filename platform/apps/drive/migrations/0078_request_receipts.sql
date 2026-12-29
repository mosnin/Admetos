-- A link may close while its folder and the files that arrived remain.
-- Keep a short-lived record of the request independent of that capability.
-- Never store its token, note, sender identity or filename in this record.
CREATE TABLE files_intake (
 id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 folder_id TEXT NOT NULL REFERENCES folder(id) ON DELETE CASCADE,
 maker TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 max_files INTEGER NOT NULL,
 max_bytes INTEGER NOT NULL
);
CREATE INDEX files_intake_folder ON files_intake(folder_id,created_at DESC,id DESC);
CREATE INDEX files_intake_lifetime ON files_intake(expires_at);
CREATE TABLE files_receipt (
 id TEXT PRIMARY KEY,
 request TEXT NOT NULL REFERENCES files_intake(id) ON DELETE CASCADE,
 file_id TEXT REFERENCES file(id) ON DELETE SET NULL,
 at INTEGER NOT NULL,
 bytes INTEGER NOT NULL,
 blocked INTEGER NOT NULL CHECK(blocked IN (0,1))
);
CREATE INDEX files_upload_reserved ON upload(by_id,org_id,bytes)
 WHERE by_type='link' AND status IN ('open','completing');
CREATE INDEX files_receipt_file ON files_receipt(file_id);
CREATE INDEX files_receipt_request ON files_receipt(request,at DESC,id DESC);

-- Include existing requests and their surviving first versions. Never
-- substitute a later revision's size or infer the content of deleted files.
INSERT INTO files_intake
 SELECT s.id,s.org_id,s.target_id,s.created_by,s.created_at,s.expires_at,s.max_files,s.max_bytes
 FROM share s JOIN folder h ON h.id=s.target_id AND h.org_id=s.org_id WHERE s.role='upload';
INSERT INTO files_receipt
 SELECT lower(hex(randomblob(12))),r.id,f.id,f.created_at,v.bytes,v.scan='blocked'
 FROM file f JOIN files_intake r ON r.id=f.created_by AND r.org_id=f.org_id
 JOIN file_version v ON v.file_id=f.id AND v.version=1 WHERE f.created_by_type='link';

CREATE TRIGGER files_intake_open AFTER INSERT ON share WHEN NEW.role='upload' BEGIN
  INSERT INTO files_intake VALUES (NEW.id,NEW.org_id,NEW.target_id,NEW.created_by,NEW.created_at,NEW.expires_at,NEW.max_files,NEW.max_bytes);
END;

-- Runs inside the original file transaction, once per submission. Retries
-- and subsequent versions cannot produce duplicate receipts.
CREATE TRIGGER files_intake_received AFTER INSERT ON file WHEN NEW.created_by_type='link' BEGIN
  INSERT INTO files_receipt
  SELECT lower(hex(randomblob(12))),r.id,NEW.id,NEW.created_at,NEW.bytes,NEW.scan='blocked'
    FROM files_intake r WHERE r.id=NEW.created_by AND r.org_id=NEW.org_id AND r.folder_id=NEW.folder_id;
END;

-- New managers receive the moved files, not a history of the former
-- account's requests. Ordinary folder moves within a space retain history.
CREATE TRIGGER files_intake_space AFTER UPDATE OF space_kind,space_ref ON folder
WHEN NEW.space_kind IS NOT OLD.space_kind OR NEW.space_ref IS NOT OLD.space_ref BEGIN
  DELETE FROM files_intake WHERE folder_id=OLD.id;
END;
