-- Keep a single latest storage request per workspace member. No file
-- identifiers, paths, messages or contact addresses are collected here.
CREATE TABLE files_capacity_request (
 org_id TEXT NOT NULL,
 user_id TEXT NOT NULL,
 id TEXT NOT NULL UNIQUE,
 prior INTEGER NOT NULL CHECK(prior>=0),
 wanted INTEGER NOT NULL CHECK(wanted>prior),
 reason TEXT NOT NULL CHECK(reason IN ('migration','project','media','backup','other')),
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','declined','withdrawn','changed')),
 created INTEGER NOT NULL,
 expires INTEGER NOT NULL CHECK(expires>created),
 decided INTEGER,
 seen INTEGER NOT NULL DEFAULT 0 CHECK(seen IN (0,1)),
 PRIMARY KEY(org_id,user_id)
) WITHOUT ROWID;
CREATE INDEX capacity_pending ON files_capacity_request(org_id,expires) WHERE state='pending';
CREATE INDEX capacity_cleanup ON files_capacity_request(expires);

-- A quota change invalidates every outstanding offer, including switches
-- back to an earlier amount. An approval and its new quota commit together.
CREATE TRIGGER capacity_superseded AFTER UPDATE OF quota_bytes ON org_usage
WHEN NEW.quota_bytes!=OLD.quota_bytes BEGIN
 UPDATE files_capacity_request SET state='changed' WHERE org_id=NEW.org_id AND state='pending';
END;
CREATE TRIGGER capacity_approval AFTER UPDATE OF state ON files_capacity_request
WHEN OLD.state='pending' AND NEW.state='approved' BEGIN
 UPDATE org_usage SET quota_bytes=NEW.wanted
 WHERE org_id=NEW.org_id AND personal=0 AND deleting=0 AND quota_bytes=NEW.prior
   AND used_bytes+reserved_bytes<=NEW.wanted;
 SELECT RAISE(ABORT,'capacity_changed') WHERE changes()<>1;
END;
CREATE TRIGGER capacity_departure AFTER INSERT ON departed BEGIN
 DELETE FROM files_capacity_request WHERE org_id=NEW.org_id AND user_id=NEW.user_id;
END;
CREATE TRIGGER capacity_shutdown AFTER UPDATE OF deleting ON org_usage WHEN NEW.deleting=1 BEGIN
 DELETE FROM files_capacity_request WHERE org_id=NEW.org_id;
END;
