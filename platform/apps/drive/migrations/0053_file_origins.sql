-- The product receives a random, expiring hint. Folder, workspace and
-- person remain inside Files. Consumption is atomic with publication.
CREATE TABLE files_template_start(
 id TEXT PRIMARY KEY,org_id TEXT NOT NULL,author TEXT NOT NULL,
 stamp TEXT NOT NULL,space TEXT NOT NULL,folder_id TEXT,expires_at INTEGER NOT NULL,used_by TEXT
);
CREATE INDEX files_template_end ON files_template_start(expires_at);
CREATE INDEX files_template_author ON files_template_start(org_id,author);
CREATE TABLE files_product_result(
 file_id TEXT NOT NULL,version_id TEXT PRIMARY KEY,org_id TEXT NOT NULL,author TEXT NOT NULL,
 app TEXT NOT NULL,provider TEXT NOT NULL,origin TEXT NOT NULL,creator TEXT NOT NULL,
 label TEXT NOT NULL,kind TEXT NOT NULL,stamp TEXT NOT NULL,
 source_file TEXT,source_version TEXT,response_id TEXT
);
CREATE INDEX files_result_source ON files_product_result(source_version);
CREATE INDEX files_result_author ON files_product_result(org_id,author);
CREATE TRIGGER files_template_closed AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_template_start WHERE org_id=NEW.org_id;
END;
CREATE TRIGGER files_template_departed AFTER INSERT ON departed BEGIN
 DELETE FROM files_template_start WHERE org_id=NEW.org_id AND author=NEW.user_id;
 UPDATE files_product_result SET response_id=NULL WHERE org_id=NEW.org_id AND author=NEW.user_id;
END;
CREATE TRIGGER files_origin_forgotten AFTER DELETE ON file_version BEGIN
 DELETE FROM files_product_result WHERE version_id=OLD.id;
 UPDATE files_product_result SET source_version=NULL,source_file=NULL WHERE source_version=OLD.id;
END;
