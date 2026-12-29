-- Extend the existing 512 KiB index in bounded, overlapping pieces.
-- The ranges and retry cursor belong to the current clean version only.
-- Nothing here grants access. Discovery joins live file permissions.
CREATE TABLE files_search_tail (
 file_id TEXT PRIMARY KEY,
 org_id TEXT NOT NULL,
 version_id TEXT NOT NULL,
 goal INTEGER NOT NULL CHECK(goal>524288 AND goal<=8388608),
 through INTEGER NOT NULL DEFAULT 524288 CHECK(through>=524288 AND through<=goal),
 attempts INTEGER NOT NULL DEFAULT 0,
 next_at INTEGER NOT NULL DEFAULT 0,
 lease TEXT
);
CREATE INDEX files_tail_ready ON files_search_tail(next_at,file_id)
 WHERE through<goal AND attempts<3;
CREATE TABLE files_search_piece (
 doc INTEGER PRIMARY KEY,
 file_id TEXT NOT NULL,
 start_byte INTEGER NOT NULL,
 UNIQUE(file_id,start_byte)
);
CREATE VIRTUAL TABLE file_text_more USING fts5(body, tokenize='unicode61 remove_diacritics 2');

CREATE TRIGGER files_tail_remove AFTER DELETE ON files_search_tail BEGIN
 DELETE FROM file_text_more WHERE rowid IN (SELECT doc FROM files_search_piece WHERE file_id=OLD.file_id);
 DELETE FROM files_search_piece WHERE file_id=OLD.file_id;
END;
CREATE TRIGGER files_tail_deleted AFTER DELETE ON file BEGIN
 DELETE FROM files_search_tail WHERE file_id=OLD.id;
END;
CREATE TRIGGER files_tail_replaced AFTER UPDATE OF version_id,scan ON file
 WHEN OLD.version_id<>NEW.version_id OR OLD.scan<>NEW.scan BEGIN
 DELETE FROM files_search_tail WHERE file_id=OLD.id;
 INSERT INTO files_search_tail(file_id,org_id,version_id,goal)
 SELECT NEW.id,NEW.org_id,NEW.version_id,min(8388608,NEW.bytes)
 WHERE NEW.scan='clean' AND NEW.bytes>524288
 AND NEW.media_type IN ('text/plain','text/markdown','text/csv','application/json','text/tab-separated-values');
END;
CREATE TRIGGER files_tail_start AFTER INSERT ON file
 WHEN NEW.scan='clean' AND NEW.bytes>524288
 AND NEW.media_type IN ('text/plain','text/markdown','text/csv','application/json','text/tab-separated-values')
 BEGIN
 INSERT INTO files_search_tail(file_id,org_id,version_id,goal)
 VALUES(NEW.id,NEW.org_id,NEW.version_id,min(8388608,NEW.bytes));
END;

-- Existing clean files are continued by the scheduled sweep, without
-- fetching content or rewriting existing text during migration.
INSERT INTO files_search_tail(file_id,org_id,version_id,goal)
 SELECT id,org_id,version_id,min(8388608,bytes) FROM file
 WHERE scan='clean' AND bytes>524288
 AND media_type IN ('text/plain','text/markdown','text/csv','application/json','text/tab-separated-values');
