-- Personal positions are never returned in a workspace activity feed.
CREATE TABLE files_position (
 org_id TEXT NOT NULL, user_id TEXT NOT NULL, file_id TEXT NOT NULL,
 version_id TEXT NOT NULL, kind TEXT NOT NULL, value INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 PRIMARY KEY(org_id,user_id,file_id,version_id)
);
CREATE INDEX files_position_expiry ON files_position(updated_at);
CREATE INDEX files_position_version ON files_position(version_id);
CREATE TRIGGER files_position_leave AFTER INSERT ON departed BEGIN
 DELETE FROM files_position WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;

-- Plain text and time coordinates only. One bounded annotation per language
-- and revision, indexed independently of the blob-derived text excerpt.
CREATE TABLE files_track (
 org_id TEXT NOT NULL,file_id TEXT NOT NULL,version_id TEXT NOT NULL,
 language TEXT NOT NULL,label TEXT NOT NULL,revision INTEGER NOT NULL,
 cues TEXT NOT NULL,updated_at INTEGER NOT NULL,updated_by TEXT NOT NULL,
 PRIMARY KEY(version_id,language)
);
CREATE INDEX files_track_ref ON files_track(file_id,version_id);
CREATE VIRTUAL TABLE file_text_captions USING fts5 (
 body, org_id UNINDEXED,file_id UNINDEXED,version_id UNINDEXED,language UNINDEXED,ms UNINDEXED,
 tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TRIGGER files_caption_insert AFTER INSERT ON files_track BEGIN
 INSERT INTO file_text_captions(body,org_id,file_id,version_id,language,ms)
 SELECT json_extract(value,'$.text'),NEW.org_id,NEW.file_id,NEW.version_id,NEW.language,json_extract(value,'$.start') FROM json_each(NEW.cues);
END;
CREATE TRIGGER files_caption_delete AFTER DELETE ON files_track BEGIN
 DELETE FROM file_text_captions WHERE version_id=OLD.version_id AND language=OLD.language;
END;
CREATE TRIGGER files_caption_update AFTER UPDATE ON files_track BEGIN
 DELETE FROM file_text_captions WHERE version_id=OLD.version_id AND language=OLD.language;
 INSERT INTO file_text_captions(body,org_id,file_id,version_id,language,ms)
 SELECT json_extract(value,'$.text'),NEW.org_id,NEW.file_id,NEW.version_id,NEW.language,json_extract(value,'$.start') FROM json_each(NEW.cues);
END;
CREATE TRIGGER files_reader_version AFTER DELETE ON file_version BEGIN
 DELETE FROM files_position WHERE version_id=OLD.id;
 DELETE FROM files_track WHERE version_id=OLD.id;
END;
