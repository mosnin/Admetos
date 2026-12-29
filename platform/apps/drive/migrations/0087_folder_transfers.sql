-- Private folder recovery receipts. No local paths, per-file names,
-- device handles, file bytes, upload tokens or session credentials.
CREATE TABLE files_tree_batch (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
 nonce TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL, created INTEGER NOT NULL,
 space TEXT NOT NULL, root TEXT, name TEXT NOT NULL, stamp TEXT NOT NULL,
 fingerprint TEXT NOT NULL, bytes INTEGER NOT NULL CHECK(bytes>=0),
 files INTEGER NOT NULL CHECK(files BETWEEN 1 AND 2000),
 folders INTEGER NOT NULL CHECK(folders BETWEEN 1 AND 2000),
 revision INTEGER NOT NULL DEFAULT 1,
 saved INTEGER NOT NULL DEFAULT 0, discarded INTEGER NOT NULL DEFAULT 0,
 created_dirs INTEGER NOT NULL DEFAULT 0,
 empty_slots TEXT NOT NULL, empty_left INTEGER NOT NULL
);
CREATE INDEX files_tree_scope ON files_tree_batch(org_id,user_id,expires);
CREATE INDEX files_tree_expiry ON files_tree_batch(expires);

CREATE TABLE files_tree_slot(
 batch TEXT NOT NULL REFERENCES files_tree_batch(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('file','folder')),
 slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 1999),
 ref TEXT NOT NULL UNIQUE,
 PRIMARY KEY(batch,kind,slot)
) WITHOUT ROWID;

-- An entry lands in the same transaction as its folder or quota hold.
-- Keep finished slots until expiry so a moved or deleted original never
-- looks like an unstarted file. Recovery does not restore deleted items.
CREATE TRIGGER files_tree_created AFTER INSERT ON files_tree_slot
 WHEN NEW.kind='folder' BEGIN
 UPDATE files_tree_batch SET
   created_dirs=created_dirs+(substr(NEW.ref,1,1)<>'~'),
   empty_left=empty_left-CASE WHEN empty_left>0 AND NEW.slot IN (SELECT value FROM json_each(empty_slots)) THEN 1 ELSE 0 END
   WHERE id=NEW.batch;
END;
-- An explicit cancellation occupies the same unique position as a start.
-- Keep the stopper even after the pending upload is discarded or swept.
CREATE TRIGGER files_tree_skip AFTER INSERT ON files_tree_slot
 WHEN NEW.kind='file' AND substr(NEW.ref,1,1)='~' BEGIN
 UPDATE files_tree_batch SET discarded=discarded+1 WHERE id=NEW.batch;
END;
CREATE TRIGGER files_tree_saved AFTER UPDATE OF status ON upload
 WHEN NEW.status IN ('completed','aborted') AND OLD.status NOT IN ('completed','aborted') BEGIN
 UPDATE files_tree_batch SET saved=saved+(NEW.status='completed'),discarded=discarded+(NEW.status='aborted') WHERE id=(
   SELECT batch FROM files_tree_slot WHERE kind='file' AND ref=NEW.id
 );
END;
CREATE TRIGGER files_tree_departed AFTER INSERT ON departed BEGIN
 DELETE FROM files_tree_batch WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER files_tree_closed AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_tree_batch WHERE org_id=NEW.org_id;
END;
-- A moved, renamed or trashed folder is no longer part of the approved
-- tree. Reversing the operation does not reinstate a stale path claim.
CREATE TRIGGER files_tree_path AFTER UPDATE OF parent_id,name,trashed_at,space_kind,space_ref ON folder
 WHEN substr(OLD.drop_batch,1,4)='trq_' AND (
  NEW.parent_id IS NOT OLD.parent_id OR NEW.name IS NOT OLD.name OR NEW.trashed_at IS NOT OLD.trashed_at
  OR NEW.space_kind IS NOT OLD.space_kind OR NEW.space_ref IS NOT OLD.space_ref
 ) BEGIN
 UPDATE folder SET drop_batch=NULL WHERE id=NEW.id;
END;
