-- A budget limits distinct bytes reachable from a library, including history
-- and Trash, plus outstanding uploads. An R2 object shared across spaces can
-- be retained by both. Only the existing counted row contributes to billing.
-- Private libraries use ONE opaque aggregate. No user, file name or path is
-- part of a published budget. Ownership handoff preserves that aggregate.
CREATE TABLE files_space_usage(
 org_id TEXT NOT NULL, area TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0),
 attributed INTEGER NOT NULL DEFAULT 0 CHECK(attributed>=0),
 reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved>=0),
 ceiling INTEGER CHECK(ceiling IS NULL OR ceiling>=0),
 warning INTEGER NOT NULL DEFAULT 80 CHECK(warning BETWEEN 50 AND 100),
 revision INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(org_id,area)
);
CREATE TABLE files_space_object(
 org_id TEXT NOT NULL, area TEXT NOT NULL, object_key TEXT NOT NULL,
 bytes INTEGER NOT NULL CHECK(bytes>=0),refs INTEGER NOT NULL CHECK(refs>=0),
 billable INTEGER NOT NULL CHECK(billable>=0),
 PRIMARY KEY(org_id,area,object_key)
) WITHOUT ROWID;

-- Incremental aggregates let the quota guard run in an indexed point lookup
-- instead of scanning the entire library on each multipart upload.
CREATE TRIGGER space_first_object AFTER INSERT ON files_space_object BEGIN
 INSERT INTO files_space_usage(org_id,area,used,attributed)
  VALUES(NEW.org_id,NEW.area,NEW.bytes,NEW.billable*NEW.bytes)
 ON CONFLICT(org_id,area) DO UPDATE SET used=used+excluded.used,attributed=attributed+excluded.attributed;
END;
CREATE TRIGGER space_last_object AFTER DELETE ON files_space_object BEGIN
 UPDATE files_space_usage SET used=used-OLD.bytes,attributed=attributed-OLD.billable*OLD.bytes
 WHERE org_id=OLD.org_id AND area=OLD.area;
END;
CREATE TRIGGER space_count_object AFTER UPDATE OF billable,refs ON files_space_object BEGIN
 UPDATE files_space_usage SET attributed=attributed+(NEW.billable-OLD.billable)*NEW.bytes
 WHERE NEW.billable<>OLD.billable AND org_id=NEW.org_id AND area=NEW.area;
 DELETE FROM files_space_object WHERE NEW.refs=0 AND org_id=NEW.org_id AND area=NEW.area AND object_key=NEW.object_key;
END;

INSERT INTO files_space_object(org_id,area,object_key,bytes,refs,billable)
 SELECT v.org_id,CASE WHEN f.space_kind IN ('team','app') THEN f.space_kind||':'||f.space_ref ELSE f.space_kind END,
 v.object_key,max(v.bytes),count(*),sum(v.counted)
 FROM file_version v JOIN file f ON f.id=v.file_id
 GROUP BY 1,2,3;

INSERT INTO files_space_usage(org_id,area,reserved)
 SELECT org_id,CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END,sum(bytes)
 FROM upload WHERE status IN ('open','completing') GROUP BY 1,2
 ON CONFLICT(org_id,area) DO UPDATE SET reserved=excluded.reserved;

CREATE TRIGGER space_add_version AFTER INSERT ON file_version BEGIN
 INSERT INTO files_space_object(org_id,area,object_key,bytes,refs,billable)
 SELECT NEW.org_id,CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END,
 NEW.object_key,NEW.bytes,1,NEW.counted FROM file WHERE id=NEW.file_id
 ON CONFLICT(org_id,area,object_key) DO UPDATE SET refs=refs+1,billable=billable+NEW.counted;
END;
CREATE TRIGGER space_drop_version AFTER DELETE ON file_version BEGIN
 UPDATE files_space_object SET refs=refs-1,billable=billable-OLD.counted WHERE org_id=OLD.org_id
 AND area=(SELECT CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END FROM file WHERE id=OLD.file_id)
 AND object_key=OLD.object_key;
END;
-- When a same-space duplicate is folded into the original object the new
-- version is kept, but its temporary storage key stops being represented.
CREATE TRIGGER space_reuse_version AFTER UPDATE OF object_key,counted ON file_version WHEN OLD.object_key<>NEW.object_key BEGIN
 UPDATE files_space_object SET refs=refs-1,billable=billable-OLD.counted WHERE org_id=OLD.org_id
 AND area=(SELECT CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END FROM file WHERE id=OLD.file_id)
 AND object_key=OLD.object_key;
 INSERT INTO files_space_object(org_id,area,object_key,bytes,refs,billable)
 SELECT NEW.org_id,CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END,
 NEW.object_key,NEW.bytes,1,NEW.counted FROM file WHERE id=NEW.file_id
 ON CONFLICT(org_id,area,object_key) DO UPDATE SET refs=refs+1,billable=billable+NEW.counted;
END;
CREATE TRIGGER space_transfer_charge AFTER UPDATE OF counted ON file_version
 WHEN OLD.counted<>NEW.counted AND OLD.object_key=NEW.object_key BEGIN
 UPDATE files_space_object SET billable=billable+NEW.counted-OLD.counted WHERE org_id=NEW.org_id
 AND area=(SELECT CASE WHEN space_kind IN ('team','app') THEN space_kind||':'||space_ref ELSE space_kind END FROM file WHERE id=NEW.file_id)
 AND object_key=NEW.object_key;
END;

-- A new upload must fit even before deduplication. Its file_version is
-- inserted with counted=1 while its reservation is still held. A copy, by
-- contrast, consumes no account reservation and must check the destination
-- here on its first reference. Same-space copies and restores are free.
CREATE TRIGGER space_check_copy BEFORE INSERT ON files_space_object
 WHEN NEW.billable=0 AND NOT EXISTS(
  SELECT 1 FROM files_space_object WHERE org_id=NEW.org_id AND area=NEW.area AND object_key=NEW.object_key)
 AND EXISTS(SELECT 1 FROM files_space_usage
  WHERE org_id=NEW.org_id AND area=NEW.area AND ceiling IS NOT NULL AND used+reserved+NEW.bytes>ceiling)
 BEGIN SELECT RAISE(ABORT,'files_space_full'); END;

CREATE TRIGGER space_hold_upload AFTER INSERT ON upload WHEN NEW.status IN ('open','completing') BEGIN
 INSERT INTO files_space_usage(org_id,area,reserved)
 VALUES(NEW.org_id,CASE WHEN NEW.space_kind IN ('team','app') THEN NEW.space_kind||':'||NEW.space_ref ELSE NEW.space_kind END,NEW.bytes)
 ON CONFLICT(org_id,area) DO UPDATE SET reserved=reserved+excluded.reserved;
 SELECT RAISE(ABORT,'files_space_full') WHERE EXISTS(
  SELECT 1 FROM files_space_usage WHERE org_id=NEW.org_id
  AND area=CASE WHEN NEW.space_kind IN ('team','app') THEN NEW.space_kind||':'||NEW.space_ref ELSE NEW.space_kind END
  AND ceiling IS NOT NULL AND used+reserved>ceiling);
END;
CREATE TRIGGER space_release_upload AFTER UPDATE OF status ON upload
 WHEN OLD.status IN ('open','completing') AND NEW.status IN ('completed','aborted') BEGIN
 UPDATE files_space_usage SET reserved=reserved-OLD.bytes WHERE org_id=OLD.org_id
 AND area=CASE WHEN OLD.space_kind IN ('team','app') THEN OLD.space_kind||':'||OLD.space_ref ELSE OLD.space_kind END;
END;
CREATE TRIGGER space_forget_upload AFTER DELETE ON upload WHEN OLD.status IN ('open','completing') BEGIN
 UPDATE files_space_usage SET reserved=reserved-OLD.bytes WHERE org_id=OLD.org_id
 AND area=CASE WHEN OLD.space_kind IN ('team','app') THEN OLD.space_kind||':'||OLD.space_ref ELSE OLD.space_kind END;
END;
CREATE TRIGGER space_forget_usage AFTER DELETE ON org_usage BEGIN
 DELETE FROM files_space_object WHERE org_id=OLD.org_id;
 DELETE FROM files_space_usage WHERE org_id=OLD.org_id;
END;
