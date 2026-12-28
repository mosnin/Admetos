-- A meeting is an ordinary folder with optional live references.
-- Every reference is independently resolved with the reader's own rights.
CREATE TABLE files_project (
 folder_id TEXT PRIMARY KEY,org_id TEXT NOT NULL,author TEXT NOT NULL,
 request TEXT NOT NULL,proof TEXT NOT NULL,meeting_date TEXT,created_at INTEGER NOT NULL,
 UNIQUE(org_id,author,request)
);
CREATE TABLE files_project_ref (
 id TEXT PRIMARY KEY,folder_id TEXT NOT NULL,file_id TEXT NOT NULL,version_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,UNIQUE(folder_id,file_id)
);
CREATE INDEX files_project_targets ON files_project_ref(file_id);
CREATE TRIGGER files_project_drop AFTER DELETE ON folder BEGIN
 DELETE FROM files_project_ref WHERE folder_id=OLD.id;
 DELETE FROM files_project WHERE folder_id=OLD.id;
END;
CREATE TRIGGER files_project_forget AFTER DELETE ON file BEGIN
 DELETE FROM files_project_ref WHERE file_id=OLD.id;
END;
