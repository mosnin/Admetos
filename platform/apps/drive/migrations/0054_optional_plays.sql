-- Count a play only on request. A per-version, per-day digest supports
-- deduplication and same-day withdrawal without a named watch history.
CREATE TABLE files_play_setting(
 version_id TEXT PRIMARY KEY,file_id TEXT NOT NULL,org_id TEXT NOT NULL,
 days INTEGER NOT NULL CHECK(days IN (0,7,30)),revision INTEGER NOT NULL
);
CREATE TABLE files_play(
 version_id TEXT NOT NULL,day INTEGER NOT NULL,receipt TEXT NOT NULL,
 expires INTEGER NOT NULL,PRIMARY KEY(version_id,day,receipt)
);
CREATE INDEX files_play_expiry ON files_play(expires);
CREATE TRIGGER files_play_end AFTER DELETE ON file_version BEGIN
 DELETE FROM files_play_setting WHERE version_id=OLD.id;
 DELETE FROM files_play WHERE version_id=OLD.id;
END;
CREATE TRIGGER files_play_reset AFTER UPDATE ON files_play_setting BEGIN
 DELETE FROM files_play WHERE version_id=NEW.version_id;
END;
