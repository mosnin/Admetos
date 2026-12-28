-- The receipt code never appears in a URL or in storage. A code digest
-- identifies an offer, and a separate keyed tag binds its destination.
CREATE TABLE files_account_copy(
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE,
  org_id TEXT NOT NULL,user_id TEXT NOT NULL,sender TEXT NOT NULL,role TEXT NOT NULL,
  personal INTEGER NOT NULL,session_key TEXT NOT NULL,policy_revision INTEGER NOT NULL,
  file_id TEXT NOT NULL,version_id TEXT NOT NULL,revision INTEGER NOT NULL,
  target_org TEXT,recipient TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL
);
CREATE INDEX copy_sender ON files_account_copy(org_id,user_id,expires);
CREATE INDEX copy_target ON files_account_copy(target_org);
CREATE INDEX copy_expiry ON files_account_copy(expires);
CREATE INDEX copy_file ON files_account_copy(file_id);
-- A copy uses an ordinary quota reservation, its own object key, parts,
-- digest verification, inspection, index and cleanup. It cannot be resumed
-- through a browser upload ticket or used to replace another file.
ALTER TABLE upload ADD COLUMN account_copy TEXT;
CREATE UNIQUE INDEX incoming_copy ON upload(json_extract(account_copy,'$.id'))
 WHERE account_copy IS NOT NULL AND status IN ('open','completing','completed');
CREATE INDEX copies_receiving ON upload(org_id,by_id,expires_at)
 WHERE account_copy IS NOT NULL AND status IN ('open','completing');
CREATE TRIGGER copy_changed AFTER UPDATE OF version_id,revision,trashed_at,scan ON file
 WHEN NEW.version_id<>OLD.version_id OR NEW.revision<>OLD.revision OR NEW.trashed_at IS NOT NULL OR NEW.scan<>'clean'
 BEGIN DELETE FROM files_account_copy WHERE file_id=OLD.id; END;
CREATE TRIGGER copy_removed AFTER DELETE ON file BEGIN
 DELETE FROM files_account_copy WHERE file_id=OLD.id;
END;
CREATE TRIGGER copy_departed AFTER INSERT ON departed BEGIN
 DELETE FROM files_account_copy WHERE (org_id=NEW.org_id OR target_org=NEW.org_id) AND user_id=NEW.user_id;
END;
CREATE TRIGGER copy_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_account_copy WHERE org_id=NEW.org_id OR target_org=NEW.org_id;
END;
CREATE TRIGGER copy_withdraw AFTER DELETE ON files_account_copy BEGIN
 -- Make a revoked, incomplete reservation eligible for immediate cleanup.
 UPDATE upload SET expires_at=0 WHERE account_copy IS NOT NULL AND status IN ('open','completing','completed')
 AND json_extract(account_copy,'$.id')=OLD.id AND status='open';
END;
CREATE TRIGGER release_account_copy AFTER UPDATE OF status ON upload
 WHEN NEW.account_copy IS NOT NULL AND NEW.status IN ('completed','aborted') BEGIN
 UPDATE upload SET account_copy=NULL WHERE id=NEW.id;
END;
