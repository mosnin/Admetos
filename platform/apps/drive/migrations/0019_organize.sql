-- Personal navigation never confers access. References contain no names,
-- thumbnails, prior grants or object keys. Broken shortcuts are removable.
CREATE TABLE files_personal (
 org_id TEXT NOT NULL, user_id TEXT NOT NULL, settings TEXT NOT NULL CHECK(json_valid(settings)),
 PRIMARY KEY(org_id,user_id)
);
ALTER TABLE file_preference ADD COLUMN dismissed_at INTEGER;
CREATE TABLE file_collection (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL,
 name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 80), created_at INTEGER NOT NULL,
 UNIQUE(org_id,user_id,name)
);
CREATE TABLE file_reference (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL, location TEXT NOT NULL,
 target_id TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(org_id,user_id,location,target_id)
);
CREATE INDEX refs_by_destination ON file_reference(org_id,user_id,location,created_at DESC);
CREATE INDEX refs_by_target ON file_reference(org_id,user_id,target_id);
CREATE TRIGGER collection_deleted AFTER DELETE ON file_collection BEGIN
 DELETE FROM file_reference WHERE org_id=old.org_id AND user_id=old.user_id AND location=old.id;
END;
CREATE TABLE file_details (
 org_id TEXT NOT NULL, target_id TEXT NOT NULL, description TEXT NOT NULL CHECK(length(description)<=2000),
 updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(org_id,target_id)
);
CREATE TABLE files_label (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 60),
 choices TEXT NOT NULL CHECK(json_valid(choices)), UNIQUE(org_id,name)
);
CREATE TABLE file_assignment (
 org_id TEXT NOT NULL, target_id TEXT NOT NULL, label_id TEXT NOT NULL REFERENCES files_label(id) ON DELETE CASCADE,
 value TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(org_id,target_id,label_id)
);
CREATE INDEX files_by_label ON file_assignment(org_id,label_id,value,target_id);
CREATE TRIGGER files_label_removed AFTER DELETE ON files_label BEGIN
 DELETE FROM file_assignment WHERE org_id=old.org_id AND label_id=old.id;
END;
CREATE TRIGGER organize_cleanup_file AFTER DELETE ON file BEGIN
 DELETE FROM file_details WHERE org_id=old.org_id AND target_id=old.id;
 DELETE FROM file_assignment WHERE org_id=old.org_id AND target_id=old.id;
 DELETE FROM file_reference WHERE org_id=old.org_id AND (location=old.id OR (location GLOB 'col_*' AND target_id=old.id));
END;
CREATE TRIGGER organize_cleanup_folder AFTER DELETE ON folder BEGIN
 DELETE FROM file_details WHERE org_id=old.org_id AND target_id=old.id;
 DELETE FROM file_assignment WHERE org_id=old.org_id AND target_id=old.id;
 DELETE FROM file_reference WHERE org_id=old.org_id AND (location=old.id OR (location GLOB 'col_*' AND target_id=old.id));
END;
