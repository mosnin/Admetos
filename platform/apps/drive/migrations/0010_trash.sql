-- A confirmed deletion is final immediately. The worker reclaims large trees
-- in bounded groups, retaining the requesting person for the per-item audit.
CREATE TABLE file_deletion (
  target_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  requested_at INTEGER NOT NULL
);
CREATE INDEX file_deletion_batch ON file_deletion(batch_id);
CREATE INDEX file_deletion_age ON file_deletion(requested_at);
CREATE INDEX file_trashed_tree ON file(trashed_via) WHERE trashed_via IS NOT NULL;
CREATE INDEX folder_trashed_tree ON folder(trashed_via) WHERE trashed_via IS NOT NULL;

CREATE TRIGGER file_deletion_final BEFORE UPDATE OF trashed_at ON file
WHEN NEW.trashed_at IS NULL AND EXISTS (SELECT 1 FROM file_deletion WHERE target_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'deletion_final');
END;
CREATE TRIGGER folder_deletion_final BEFORE UPDATE OF trashed_at ON folder
WHEN NEW.trashed_at IS NULL AND EXISTS (SELECT 1 FROM file_deletion WHERE target_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'deletion_final');
END;

-- A restore winning a race with expiry rolls back the entire purge batch,
-- including any changes to usage, grants and the object's reference count.
CREATE TRIGGER file_delete_trashed BEFORE DELETE ON file
WHEN OLD.trashed_at IS NULL AND NOT EXISTS (SELECT 1 FROM org_usage WHERE org_id = OLD.org_id AND deleting = 1)
BEGIN
  SELECT RAISE(ABORT, 'file_already_restored');
END;
CREATE TRIGGER file_deletion_done AFTER DELETE ON file BEGIN
  DELETE FROM file_deletion WHERE target_id = OLD.id;
END;
CREATE TRIGGER folder_deletion_done AFTER DELETE ON folder BEGIN
  DELETE FROM file_deletion WHERE target_id = OLD.id;
END;

-- R2 and search cannot participate in a D1 transaction. Persist the cleanup
-- work until the external delete succeeds, including on a worker restart.
CREATE TABLE file_cleanup (
  kind TEXT NOT NULL CHECK (kind IN ('object', 'index')),
  ref TEXT NOT NULL,
  org_id TEXT NOT NULL,
  PRIMARY KEY(kind, ref)
);
CREATE TRIGGER file_cleanup_object AFTER DELETE ON file_version
WHEN NOT EXISTS (SELECT 1 FROM file_version WHERE object_key = OLD.object_key)
BEGIN
  INSERT OR IGNORE INTO file_cleanup(kind, ref, org_id) VALUES ('object', OLD.object_key, OLD.org_id);
END;
CREATE TRIGGER file_cleanup_index AFTER DELETE ON file BEGIN
  INSERT OR IGNORE INTO file_cleanup(kind, ref, org_id) VALUES ('index', OLD.id, OLD.org_id);
END;
