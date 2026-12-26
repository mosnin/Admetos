-- A person's reading history and stars never grant access. They follow ids
-- across moves and renames. They are never emitted on the shared activity bus.
CREATE TABLE file_preference (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  starred_at INTEGER,
  opened_at INTEGER,
  PRIMARY KEY (org_id, user_id, target_id)
);
CREATE INDEX file_preference_recent ON file_preference(org_id, user_id, opened_at DESC);
CREATE INDEX file_preference_star ON file_preference(org_id, user_id, starred_at DESC);
CREATE INDEX file_preference_target ON file_preference(target_id);
CREATE TRIGGER file_forget_preferences AFTER DELETE ON file BEGIN
  DELETE FROM file_preference WHERE target_id = OLD.id;
END;
CREATE TRIGGER folder_forget_preferences AFTER DELETE ON folder BEGIN
  DELETE FROM file_preference WHERE target_id = OLD.id;
  DELETE FROM share WHERE target_id = OLD.id AND target_kind = 'folder';
END;

-- The editor names the version that was read. Check it in the same D1
-- transaction that appends a version so competing saves cannot lose work.
ALTER TABLE upload ADD COLUMN base_version_id TEXT;
CREATE UNIQUE INDEX upload_edit_version ON upload(version_id) WHERE base_version_id IS NOT NULL;
CREATE TRIGGER file_edit_base BEFORE INSERT ON file_version
WHEN EXISTS (SELECT 1 FROM upload u WHERE u.version_id = NEW.id AND u.base_version_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM file f WHERE f.id = NEW.file_id AND f.version_id = u.base_version_id AND f.trashed_at IS NULL))
BEGIN
  SELECT RAISE(ABORT, 'stale_file_version');
END;

ALTER TABLE folder ADD COLUMN updated_at INTEGER;
-- Guard the tree when two moves race. Leaves, including trashed children,
-- must still fit inside the maximum depth of 32 (including the space root).
CREATE TRIGGER folder_valid_move BEFORE UPDATE OF parent_id ON folder
WHEN NEW.parent_id IS NOT NULL AND NEW.parent_id IS NOT OLD.parent_id
BEGIN
  SELECT RAISE(ABORT, 'invalid_folder_move')
  WHERE NOT EXISTS (SELECT 1 FROM folder f WHERE f.id = NEW.parent_id AND f.org_id = OLD.org_id
      AND f.space_kind = OLD.space_kind AND f.space_ref = OLD.space_ref AND f.trashed_at IS NULL)
    OR (WITH RECURSIVE
        parents(id, depth) AS (
          SELECT NEW.parent_id, 1 UNION ALL
          SELECT f.parent_id, p.depth + 1 FROM folder f JOIN parents p ON f.id = p.id WHERE f.parent_id IS NOT NULL
        ),
        children(id, depth) AS (
          SELECT OLD.id, 1 UNION ALL
          SELECT f.id, c.depth + 1 FROM folder f JOIN children c ON f.parent_id = c.id
        )
        SELECT EXISTS (SELECT 1 FROM parents WHERE id = OLD.id)
          OR (SELECT max(depth) FROM parents) + (SELECT max(depth) FROM children) > 31);
END;
CREATE INDEX file_size ON file(org_id, bytes DESC, id) WHERE trashed_at IS NULL;
