-- Populated and removed in the same D1 batch. No file names, signatures,
-- download links or reusable authorization live in this guard.
CREATE TABLE files_team_move (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, actor TEXT NOT NULL,
 team TEXT NOT NULL, targets TEXT NOT NULL CHECK(json_valid(targets))
);

-- Changing the underlying team space is reserved for a reviewed private transfer.
-- Detach the selected root. Children keep their current parents and IDs.
CREATE TRIGGER folder_team_move BEFORE UPDATE OF space_kind,space_ref ON folder
 WHEN (OLD.space_kind='team' OR NEW.space_kind='team') AND (OLD.space_kind<>NEW.space_kind OR OLD.space_ref<>NEW.space_ref) AND NOT (
   OLD.space_kind='private' AND NEW.space_kind='team' AND OLD.org_id=NEW.org_id
   AND EXISTS(SELECT 1 FROM files_team_move m WHERE m.org_id=NEW.org_id AND m.team=NEW.space_ref
     AND m.actor=OLD.space_ref AND NEW.id IN (SELECT value FROM json_each(m.targets))))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
CREATE TRIGGER file_team_move BEFORE UPDATE OF space_kind,space_ref ON file
 WHEN (OLD.space_kind='team' OR NEW.space_kind='team') AND (OLD.space_kind<>NEW.space_kind OR OLD.space_ref<>NEW.space_ref) AND NOT (
   OLD.space_kind='private' AND NEW.space_kind='team' AND OLD.org_id=NEW.org_id
   AND EXISTS(SELECT 1 FROM files_team_move m WHERE m.org_id=NEW.org_id AND m.team=NEW.space_ref
     AND m.actor=OLD.space_ref AND NEW.id IN (SELECT value FROM json_each(m.targets))))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;

-- Transfer every version's contribution to the library ledger. Object keys,
-- version identities and the workspace's counted/billable rows do not change.
-- A reused object adds space just once, even across multiple moved files.
CREATE TRIGGER move_team_objects AFTER UPDATE OF space_kind ON file
 WHEN OLD.space_kind='private' AND NEW.space_kind='team'
 BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM file_version v LEFT JOIN files_space_object o
     ON o.org_id=OLD.org_id AND o.area='private' AND o.object_key=v.object_key
     WHERE v.file_id=OLD.id AND (o.refs IS NULL OR o.bytes<>v.bytes))
   THEN RAISE(ABORT,'team_move_stale') END;
  INSERT INTO files_space_object(org_id,area,object_key,bytes,refs,billable)
   SELECT NEW.org_id,'team:'||NEW.space_ref,v.object_key,max(v.bytes),count(*),sum(v.counted)
   FROM file_version v WHERE v.file_id=NEW.id GROUP BY v.object_key
   ON CONFLICT(org_id,area,object_key) DO UPDATE SET refs=refs+excluded.refs,billable=billable+excluded.billable;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM files_space_usage WHERE org_id=NEW.org_id AND area='team:'||NEW.space_ref
     AND ceiling IS NOT NULL AND used+reserved>ceiling)
   THEN RAISE(ABORT,'files_space_full') END;
  UPDATE files_space_object SET (refs,billable)=(
    SELECT files_space_object.refs-count(*),files_space_object.billable-sum(v.counted)
    FROM file_version v WHERE v.file_id=OLD.id AND v.object_key=files_space_object.object_key)
   WHERE org_id=OLD.org_id AND area='private' AND object_key IN (SELECT object_key FROM file_version WHERE file_id=OLD.id);
 END;

-- Close races with upload, copy and ordinary move operations prepared
-- while their destination was still private. No child may straddle spaces.
CREATE TRIGGER team_move_upload BEFORE INSERT ON upload WHEN
 (NEW.folder_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND h.space_kind='team' AND (h.space_kind<>NEW.space_kind OR h.space_ref<>NEW.space_ref)))
 OR (NEW.replace_file_id IS NOT NULL AND EXISTS(SELECT 1 FROM file f WHERE f.id=NEW.replace_file_id AND f.space_kind='team' AND (f.space_kind<>NEW.space_kind OR f.space_ref<>NEW.space_ref)))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
CREATE TRIGGER team_move_folder BEFORE INSERT ON folder
 WHEN NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.parent_id AND h.space_kind='team'
   AND (h.space_kind<>NEW.space_kind OR h.space_ref<>NEW.space_ref))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
CREATE TRIGGER team_move_file BEFORE INSERT ON file
 WHEN NEW.folder_id IS NOT NULL AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND h.space_kind='team'
   AND (h.space_kind<>NEW.space_kind OR h.space_ref<>NEW.space_ref))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
CREATE TRIGGER team_move_new_parent BEFORE UPDATE OF parent_id ON folder
 WHEN NEW.parent_id IS NOT NULL AND NEW.parent_id IS NOT OLD.parent_id
  AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.parent_id AND (NEW.space_kind='team' OR h.space_kind='team')
    AND (h.space_kind<>NEW.space_kind OR h.space_ref<>NEW.space_ref))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
CREATE TRIGGER team_move_new_folder BEFORE UPDATE OF folder_id ON file
 WHEN NEW.folder_id IS NOT NULL AND NEW.folder_id IS NOT OLD.folder_id
  AND EXISTS(SELECT 1 FROM folder h WHERE h.id=NEW.folder_id AND (NEW.space_kind='team' OR h.space_kind='team')
    AND (h.space_kind<>NEW.space_kind OR h.space_ref<>NEW.space_ref))
 BEGIN SELECT RAISE(ABORT,'team_move_stale'); END;
