-- Copies and folder downloads (ADR 0053 decisions 20 and 21).
--
-- A folder is copied as a bulk plan whose operation is `copy`, so bulk_plan's CHECK gains it. SQLite cannot
-- change a CHECK in place, so the table is rebuilt the way 0005 and 0006 rebuilt theirs: copied aside, dropped
-- and filled again in the one transaction D1 applies a migration in. Nothing references bulk_plan by key.
PRAGMA defer_foreign_keys = true;

CREATE TABLE bulk_plan_copy AS SELECT * FROM bulk_plan;
DROP TABLE bulk_plan;
CREATE TABLE bulk_plan (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  -- Who made it, `user:<id>` or `agent:<id>`: only they may apply it.
  actor TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move', 'trash', 'restore', 'copy')),
  -- JSON: [{file, to, state}] (a copy's items also carry the copy they make), at most DRIVE_BULK_MAX_ITEMS.
  items TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  digest TEXT NOT NULL,
  -- The plan this one takes back, when it was made by applying another.
  undoes TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- When the apply that holds it stops holding it. Null: never started. Past: whoever made it may resume it.
  claimed_until INTEGER,
  -- Set once every item has an outcome: the answer, and when it was finished.
  applied_at INTEGER,
  result TEXT
);
INSERT INTO bulk_plan SELECT id, org_id, actor, op, items, count, digest, undoes, created_at, expires_at, claimed_until, applied_at, result FROM bulk_plan_copy;
DROP TABLE bulk_plan_copy;
CREATE INDEX bulk_plan_expiry ON bulk_plan (expires_at);

-- A folder download: the files it holds (id, version, path), fixed when the URL was made and read by the URL
-- for its five minutes. Only the files the maker could read are listed; each is checked again when it is served.
CREATE TABLE zip_ticket (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  name TEXT NOT NULL,
  -- JSON: [{file, version, path}] and the paths of what was left out, at most DRIVE_ZIP.maxFiles each.
  items TEXT NOT NULL,
  left_out TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX zip_ticket_expiry ON zip_ticket (expires_at);
