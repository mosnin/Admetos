-- Management may move between private spaces only within one workspace,
-- with the new manager's consent. Never copy a filename into the offer.
CREATE TABLE files_handoff (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, target_id TEXT NOT NULL,
 manager TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
 former TEXT NOT NULL CHECK(former IN ('none','viewer','editor')),
 keep_links INTEGER NOT NULL CHECK(keep_links IN (0,1)),
 digest TEXT NOT NULL, summary TEXT NOT NULL CHECK(json_valid(summary)),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','accepted','cancelled','declined','expired')),
 decided_at INTEGER,transition_id TEXT,
 CHECK(sender<>recipient)
);
CREATE UNIQUE INDEX files_handoff_pending ON files_handoff(org_id,target_id) WHERE status='pending';
CREATE INDEX files_handoff_for ON files_handoff(org_id,recipient,status,expires_at);
CREATE INDEX files_handoff_from ON files_handoff(org_id,sender,status,expires_at);
CREATE TRIGGER files_handoff_leave AFTER INSERT ON departed BEGIN
 UPDATE files_handoff SET status='cancelled',decided_at=NEW.at
 WHERE org_id=NEW.org_id AND status='pending' AND NEW.user_id IN (manager,sender,recipient);
END;
CREATE TRIGGER files_handoff_file_deleted AFTER DELETE ON file BEGIN
 DELETE FROM files_handoff WHERE target_id=OLD.id;
END;
CREATE TRIGGER files_handoff_folder_deleted AFTER DELETE ON folder BEGIN
 DELETE FROM files_handoff WHERE target_id=OLD.id;
END;
-- A delayed edit or creation authorized for the old space must not land
-- below a folder which now belongs to a different private library.
CREATE TRIGGER files_handoff_upload BEFORE INSERT ON upload WHEN
 (NEW.folder_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND h.space_kind='private' AND h.space_ref<>NEW.space_ref))
 OR (NEW.replace_file_id IS NOT NULL AND EXISTS(SELECT 1 FROM file f WHERE f.id=NEW.replace_file_id AND f.space_kind='private' AND f.space_ref<>NEW.space_ref))
 BEGIN SELECT RAISE(ABORT,'handoff_changed'); END;
CREATE TRIGGER files_handoff_child BEFORE INSERT ON folder WHEN
 NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.parent_id AND h.space_kind='private' AND h.space_ref<>NEW.space_ref)
 BEGIN SELECT RAISE(ABORT,'handoff_changed'); END;
CREATE TRIGGER files_handoff_leaf BEFORE INSERT ON file WHEN
 NEW.folder_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND h.space_kind='private' AND h.space_ref<>NEW.space_ref)
 BEGIN SELECT RAISE(ABORT,'handoff_changed'); END;
CREATE TRIGGER files_handoff_move BEFORE UPDATE OF folder_id ON file WHEN
 NEW.folder_id IS NOT NULL AND NEW.folder_id IS NOT OLD.folder_id AND
 EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND h.space_kind='private' AND (h.space_ref<>NEW.space_ref OR h.space_kind<>NEW.space_kind))
 BEGIN SELECT RAISE(ABORT,'handoff_changed'); END;

CREATE TABLE files_exit_review (
 org_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('member','team')),ref TEXT NOT NULL,ended_at INTEGER NOT NULL,
 reviewed_by TEXT NOT NULL,reviewed_at INTEGER NOT NULL,note TEXT NOT NULL CHECK(length(note)<=240),
 PRIMARY KEY(org_id,kind,ref,ended_at)
);
CREATE TRIGGER files_handoff_rejoin AFTER DELETE ON departed BEGIN
 DELETE FROM files_exit_review WHERE org_id=OLD.org_id AND ref=OLD.user_id AND kind='member';
 UPDATE files_handoff SET status='cancelled' WHERE org_id=OLD.org_id AND status='pending' AND manager=OLD.user_id;
END;
CREATE TRIGGER files_handoff_close AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_exit_review WHERE org_id=NEW.org_id;
 DELETE FROM files_handoff WHERE org_id=NEW.org_id;
END;
