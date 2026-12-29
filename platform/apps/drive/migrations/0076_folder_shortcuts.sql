-- A shortcut is a reference. It never changes a target's grants. Labels
-- are explicitly supplied by the author and never copied from the source.
ALTER TABLE file_reference ADD COLUMN label TEXT CHECK(label IS NULL OR length(label) BETWEEN 1 AND 80);
ALTER TABLE file_reference ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE files_folder_shortcut (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, location TEXT NOT NULL, target_id TEXT NOT NULL,
 created_by TEXT NOT NULL, created_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
 label TEXT CHECK(label IS NULL OR length(label) BETWEEN 1 AND 80),
 CHECK(location<>target_id), UNIQUE(org_id,location,target_id)
);
CREATE INDEX folder_shortcuts_by_target ON files_folder_shortcut(org_id,target_id);
CREATE INDEX folder_shortcuts_by_location ON files_folder_shortcut(org_id,location,created_at DESC,id);

-- Only a removable, untitled reference can survive the original. Removing
-- the containing folder itself drops all references located in it.
CREATE TRIGGER shortcuts_forget_file AFTER DELETE ON file BEGIN
 UPDATE files_folder_shortcut SET label=NULL,revision=revision+1 WHERE org_id=old.org_id AND target_id=old.id;
 UPDATE file_reference SET label=NULL,revision=revision+1 WHERE org_id=old.org_id AND target_id=old.id AND label IS NOT NULL;
END;
CREATE TRIGGER shortcuts_forget_folder AFTER DELETE ON folder BEGIN
 DELETE FROM files_folder_shortcut WHERE org_id=old.org_id AND location=old.id;
 UPDATE files_folder_shortcut SET label=NULL,revision=revision+1 WHERE org_id=old.org_id AND target_id=old.id;
 UPDATE file_reference SET label=NULL,revision=revision+1 WHERE org_id=old.org_id AND target_id=old.id AND label IS NOT NULL;
END;
